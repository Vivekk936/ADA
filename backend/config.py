import logging
import logging.handlers
import os
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI
from langchain_core.embeddings import Embeddings
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import BaseMessage, AIMessage
from langchain_core.outputs import ChatResult, ChatGeneration
from langchain_nvidia_ai_endpoints import ChatNVIDIA, NVIDIAEmbeddings


_BACKEND_DIR = Path(__file__).resolve().parent
_ROOT_DIR = _BACKEND_DIR.parent
load_dotenv(_BACKEND_DIR / ".env")
load_dotenv(_ROOT_DIR / ".env")
load_dotenv()

log = logging.getLogger("ada.config")


NVIDIA_BASE_URL = os.getenv("NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1")
NVIDIA_API_KEY = os.getenv("NVIDIA_API_KEY", "")

REQUEST_TIMEOUT_SECONDS = float(os.getenv("REQUEST_TIMEOUT_SECONDS", "120"))
REQUEST_MAX_RETRIES = int(os.getenv("REQUEST_MAX_RETRIES", "2"))


AGENT_MAX_STEPS = int(os.getenv("AGENT_MAX_STEPS", "25"))
AGENT_WALL_CLOCK_SECONDS = int(os.getenv("AGENT_WALL_CLOCK_SECONDS", "600"))
AGENT_MAX_TOOL_CALLS = int(os.getenv("AGENT_MAX_TOOL_CALLS", "35"))
AGENT_MAX_REPAIRS = int(os.getenv("AGENT_MAX_REPAIRS", "3"))


MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", "150000000"))
PDF_PAGE_BATCH_SIZE = int(os.getenv("PDF_PAGE_BATCH_SIZE", "25"))
CHUNK_SIZE = int(os.getenv("CHUNK_SIZE", "1000"))
CHUNK_OVERLAP = int(os.getenv("CHUNK_OVERLAP", "150"))
ENABLE_PDF_OCR = os.getenv("ENABLE_PDF_OCR", "0").lower() in ("1", "true", "yes")
INDEXING_TIMEOUT_SECONDS = int(os.getenv("INDEXING_TIMEOUT_SECONDS", "600"))

DATA_DIR = Path(os.getenv("ADA_DATA_DIR") or (_BACKEND_DIR / "ada_data"))
OUTPUT_DIR = DATA_DIR / "output"
RUNS_DIR = DATA_DIR / "runs"


def setup_logging() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(
        DATA_DIR / "ada.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger("ada")
    root.setLevel(logging.INFO)
    if not root.handlers:
        root.addHandler(handler)
        root.addHandler(logging.StreamHandler())


def _client(base_url_env: str, key_env: str) -> OpenAI:
    base_url = os.getenv(base_url_env) or os.getenv("NVIDIA_BASE_URL", NVIDIA_BASE_URL)
    api_key = os.getenv(key_env) or os.getenv("NVIDIA_API_KEY", '')
    return OpenAI(
        base_url=base_url,
        api_key=api_key or "no-key",
        timeout=REQUEST_TIMEOUT_SECONDS,
        max_retries=REQUEST_MAX_RETRIES,
    )


def chat_client() -> OpenAI:
    return _client("CHAT_BASE_URL", "CHAT_API_KEY")


def vision_client() -> OpenAI:
    return _client("VISION_BASE_URL", "VISION_API_KEY")


def embed_client() -> OpenAI:
    return _client("EMBED_BASE_URL", "EMBED_API_KEY")


CHAT_MODEL = os.getenv("CHAT_MODEL", "nvidia/nemotron-3.5-lightning-30b-a3b")
VISION_MODEL = os.getenv("VISION_MODEL", "meta/llama-3.2-11b-vision-instruct")
EMBED_MODEL = os.getenv("EMBED_MODEL", "nvidia/nemotron-3-embed-1b")


def tuned_chat_model() -> str:
    return CHAT_MODEL


class OfflineFallbackEmbeddings(Embeddings):
    def __init__(self, model_name: str = EMBED_MODEL):
        self.model_name = model_name

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        try:
            client = embed_client()
            resp = client.embeddings.create(model=self.model_name, input=texts)
            return [d.embedding for d in resp.data]
        except Exception:
            return [[0.0] * 2048 for _ in texts]

    def embed_query(self, text: str) -> list[float]:
        embs = self.embed_documents([text])
        return embs[0] if embs else [0.0] * 2048


class OfflineFallbackChatModel(BaseChatModel):
    model_name: str = CHAT_MODEL
    temperature: float = 0.1

    def _generate(self, messages: list[BaseMessage], stop: list[str] | None = None, **kwargs) -> ChatResult:
        client = chat_client()
        oai_msgs = []
        for m in messages:
            role = "user"
            if m.type == "system":
                role = "system"
            elif m.type == "ai":
                role = "assistant"
            elif m.type == "tool":
                role = "tool"
            oai_msgs.append({"role": role, "content": str(m.content)})
        resp = client.chat.completions.create(model=self.model_name, messages=oai_msgs, temperature=self.temperature)
        content = resp.choices[0].message.content or ""
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=content))])

    @property
    def _llm_type(self) -> str:
        return "nvidia-nim-chat-fallback"


def get_chat_model(temperature: float = 0.1, model: str | None = None) -> BaseChatModel:
    base_url = os.getenv("CHAT_BASE_URL") or os.getenv("NVIDIA_BASE_URL", NVIDIA_BASE_URL)
    api_key = os.getenv("CHAT_API_KEY") or os.getenv("NVIDIA_API_KEY", "")
    try:
        return ChatNVIDIA(
            model=model or CHAT_MODEL,
            api_key=api_key or "no-key",
            base_url=base_url,
            temperature=temperature,
        )
    except Exception as e:
        log.debug("ChatNVIDIA initialization failed (%s); using OfflineFallbackChatModel", e)
        return OfflineFallbackChatModel(model_name=model or CHAT_MODEL, temperature=temperature)


def get_embeddings_model(model: str | None = None) -> Embeddings:
    base_url = os.getenv("EMBED_BASE_URL") or os.getenv("NVIDIA_BASE_URL", NVIDIA_BASE_URL)
    api_key = os.getenv("EMBED_API_KEY") or os.getenv("NVIDIA_API_KEY", "")
    try:
        return NVIDIAEmbeddings(
            model=model or EMBED_MODEL,
            api_key=api_key or "no-key",
            base_url=base_url,
        )
    except Exception as e:
        log.debug("NVIDIAEmbeddings initialization failed (%s); using OfflineFallbackEmbeddings", e)
        return OfflineFallbackEmbeddings(model_name=model or EMBED_MODEL)


def keep_warm(model: str, minutes: int = 60) -> None:
    pass


EMBED_BATCH = int(os.getenv("EMBED_BATCH_SIZE") or os.getenv("EMBED_BATCH", "32"))
EMBED_BATCH_SIZE = EMBED_BATCH


def embed_texts(texts: list[str], input_type: str = "passage") -> list[list[float]]:
    if not texts:
        return []
    out: list[list[float]] = []
    try:
        embeddings_model = get_embeddings_model()
        for i in range(0, len(texts), EMBED_BATCH):
            batch = texts[i : i + EMBED_BATCH]
            if input_type == "query" and len(batch) == 1:
                out.append(embeddings_model.embed_query(batch[0]))
            else:
                out.extend(embeddings_model.embed_documents(batch))
        return out
    except Exception as e:
        log.debug("LangChain NVIDIAEmbeddings failed (%s), trying direct client fallback", e)
        client = embed_client()
        for i in range(0, len(texts), EMBED_BATCH):
            batch = texts[i : i + EMBED_BATCH]
            try:
                resp = client.embeddings.create(
                    model=EMBED_MODEL,
                    input=batch,
                    extra_body={"input_type": input_type},
                )
            except Exception:
                resp = client.embeddings.create(
                    model=EMBED_MODEL,
                    input=batch,
                )
            out.extend(d.embedding for d in resp.data)
        return out
