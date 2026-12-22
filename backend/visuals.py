import csv
import hashlib
import io
import logging
import mimetypes
import os
import re
import zipfile
from pathlib import Path

from config import DATA_DIR
from extract import IMAGE_EXTENSIONS, extension_of
from permissions import is_allowed, list_granted
import store

log = logging.getLogger("ada.visuals")

PREVIEW_DIR = DATA_DIR / "previews"
_SPACE_SPLIT_RE = re.compile(r"\s{2,}")


def _ensure_preview_dir() -> Path:
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    return PREVIEW_DIR


def resolve_document_path(filename: str) -> str | None:
    """Safely resolve a document filename inside uploads/ or granted folders."""
    safe_name = os.path.basename(filename or "").strip()
    if not safe_name or safe_name in (".", ".."):
        return None

    uploads_dir = DATA_DIR / "uploads"
    candidate = os.path.abspath(str(uploads_dir / safe_name))
    if os.path.isfile(candidate) and is_allowed(candidate):
        return candidate

    conn = store.connect()
    try:
        rows = conn.execute(
            "SELECT path FROM files WHERE path LIKE ? ORDER BY updated_at DESC LIMIT 20",
            (f"%{safe_name}",),
        ).fetchall()
        for r in rows:
            p = os.path.abspath(r["path"])
            if os.path.basename(p).lower() == safe_name.lower() and os.path.isfile(p) and is_allowed(p):
                return p
    finally:
        conn.close()

    for root in list_granted():
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in store.SKIP_DIRS]
            for f in filenames:
                if f.lower() == safe_name.lower():
                    p = os.path.abspath(os.path.join(dirpath, f))
                    if is_allowed(p):
                        return p
    return None


def _cache_key(path: str, suffix: str) -> str:
    st = os.stat(path)
    raw = f"{path}|{st.st_size}|{st.st_mtime}|{suffix}"
    return hashlib.sha1(raw.encode("utf-8", "replace")).hexdigest()[:20]


def render_document_page_png(filename: str, page: int, scale: float = 1.5) -> tuple[bytes, str] | None:
    """Return PNG/image bytes and media type for a 1-indexed page of a PDF or image file."""
    path = resolve_document_path(filename)
    if not path:
        return None

    ext = extension_of(path)
    if ext in IMAGE_EXTENSIONS:
        mime, _ = mimetypes.guess_type(path)
        with open(path, "rb") as f:
            return f.read(), mime or "image/png"

    if ext != "pdf":
        return None

    import pypdfium2 as pdfium

    scale = max(0.75, min(float(scale or 1.5), 3.0))
    cache_path = _ensure_preview_dir() / f"page_{_cache_key(path, f'p{page}_s{scale:.2f}')}.png"
    if cache_path.exists():
        return cache_path.read_bytes(), "image/png"

    pdf = pdfium.PdfDocument(path)
    page_obj = None
    bitmap = None
    try:
        total = len(pdf)
        if page < 1 or page > total:
            return None
        page_obj = pdf[page - 1]
        bitmap = page_obj.render(scale=scale)
        img = bitmap.to_pil()
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        data = buf.getvalue()
        try:
            cache_path.write_bytes(data)
        except OSError:
            pass
        return data, "image/png"
    finally:
        if bitmap is not None:
            try:
                bitmap.close()
            except Exception:
                pass
        if page_obj is not None:
            try:
                page_obj.close()
            except Exception:
                pass
        pdf.close()


def _extract_embedded_images_from_zip(path: str, prefix: str, slide_map: dict[str, tuple[int, str]] | None = None) -> list[dict]:
    items: list[dict] = []
    cache_dir = _ensure_preview_dir()
    base_key = _cache_key(path, "media")
    filename = os.path.basename(path)

    try:
        with zipfile.ZipFile(path, "r") as zf:
            names = sorted(
                n for n in zf.namelist()
                if n.startswith(prefix) and os.path.splitext(n)[1].lower().lstrip(".") in IMAGE_EXTENSIONS
            )
            for idx, name in enumerate(names, start=1):
                ext = os.path.splitext(name)[1].lower() or ".png"
                media_id = f"{base_key}_{idx}{ext}"
                out_path = cache_dir / media_id
                if not out_path.exists():
                    out_path.write_bytes(zf.read(name))
                page_num, label = (1, f"Image {idx}")
                if slide_map and name in slide_map:
                    page_num, label = slide_map[name]
                items.append({
                    "id": media_id,
                    "page": page_num,
                    "label": label,
                    "url": f"/documents/{filename}/media/{media_id}",
                })
    except Exception as e:
        log.warning("embedded image extraction failed for %s: %s", path, e)
    return items


def extract_document_images(filename: str) -> list[dict]:
    """Return embedded images/diagrams from PPTX/DOCX, or the image itself for image files."""
    path = resolve_document_path(filename)
    if not path:
        return []
    ext = extension_of(path)
    base_name = os.path.basename(path)

    if ext in IMAGE_EXTENSIONS:
        return [{
            "id": "page_1",
            "page": 1,
            "label": base_name,
            "url": f"/documents/{base_name}/page/1",
        }]

    if ext == "pptx":
        slide_map: dict[str, tuple[int, str]] = {}
        try:
            from pptx import Presentation
            from pptx.enum.shapes import MSO_SHAPE_TYPE

            prs = Presentation(path)
            for idx, slide in enumerate(prs.slides, start=1):
                title = ""
                try:
                    if slide.shapes.title and slide.shapes.title.text:
                        title = slide.shapes.title.text.strip()
                except Exception:
                    pass
                for shape in slide.shapes:
                    if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
                        try:
                            partname = str(shape.image.part.partname).lstrip("/")
                            label = f"Slide {idx}" + (f": {title}" if title else "")
                            slide_map[partname] = (idx, label)
                        except Exception:
                            pass
        except Exception as e:
            log.debug("pptx slide map fallback for %s: %s", base_name, e)
        return _extract_embedded_images_from_zip(path, "ppt/media/", slide_map)

    if ext == "docx":
        return _extract_embedded_images_from_zip(path, "word/media/")

    return []


def get_media_file(media_id: str) -> tuple[bytes, str] | None:
    safe_id = os.path.basename(media_id or "").strip()
    if not safe_id or safe_id in (".", ".."):
        return None
    target = _ensure_preview_dir() / safe_id
    if not target.is_file():
        return None
    mime, _ = mimetypes.guess_type(str(target))
    return target.read_bytes(), mime or "image/png"


def _normalize_table(rows: list[list[str]], title: str, page: int, max_rows: int = 50) -> dict | None:
    cleaned = [["" if c is None else str(c).strip() for c in row] for row in rows]
    cleaned = [r for r in cleaned if any(r)]
    if len(cleaned) < 2:
        return None
    max_cols = max(len(r) for r in cleaned)
    if max_cols < 2:
        return None
    padded = [r + [""] * (max_cols - len(r)) for r in cleaned]
    headers = [h or f"Column {i + 1}" for i, h in enumerate(padded[0])]
    data_rows = padded[1:]
    return {
        "title": title,
        "page": page,
        "headers": headers,
        "rows": data_rows[:max_rows],
        "total_rows": len(data_rows),
        "truncated": len(data_rows) > max_rows,
    }


def _extract_pdf_tables(path: str, max_tables: int, max_rows: int) -> list[dict]:
    import pypdfium2 as pdfium

    tables: list[dict] = []
    pdf = pdfium.PdfDocument(path)
    try:
        for i in range(len(pdf)):
            if len(tables) >= max_tables:
                break
            page = None
            textpage = None
            try:
                page = pdf[i]
                textpage = page.get_textpage()
                text = textpage.get_text_range() or ""
            except Exception:
                continue
            finally:
                if textpage is not None:
                    try:
                        textpage.close()
                    except Exception:
                        pass
                if page is not None:
                    try:
                        page.close()
                    except Exception:
                        pass

            lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
            buf: list[list[str]] = []

            def flush_buf():
                if len(buf) >= 3 and len(tables) < max_tables:
                    col_counts = [len(r) for r in buf]
                    common = max(set(col_counts), key=col_counts.count)
                    aligned = [r for r in buf if common >= 2 and abs(len(r) - common) <= 1]
                    if len(aligned) >= 3:
                        tbl = _normalize_table(
                            aligned,
                            title=f"Page {i + 1} Table {len([t for t in tables if t['page'] == i + 1]) + 1}",
                            page=i + 1,
                            max_rows=max_rows,
                        )
                        if tbl:
                            tables.append(tbl)
                buf.clear()

            for ln in lines:
                if "|" in ln and ln.count("|") >= 2:
                    cells = [c.strip() for c in ln.strip("|").split("|")]
                    if cells and all(set(c) <= set("-: ") for c in cells):
                        continue
                    buf.append(cells)
                elif "\t" in ln:
                    buf.append([c.strip() for c in ln.split("\t")])
                else:
                    parts = [c.strip() for c in _SPACE_SPLIT_RE.split(ln) if c.strip()]
                    if len(parts) >= 2:
                        buf.append(parts)
                    else:
                        flush_buf()
            flush_buf()
    finally:
        pdf.close()
    return tables


def extract_document_tables(filename: str, max_tables: int = 12, max_rows: int = 50) -> list[dict]:
    """Extract structured tables from uploaded spreadsheets, CSV/TSV, DOCX, PPTX, or PDFs."""
    path = resolve_document_path(filename)
    if not path:
        return []
    ext = extension_of(path)
    tables: list[dict] = []

    try:
        if ext in ("xlsx", "xlsm"):
            import openpyxl

            wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
            try:
                for idx, ws in enumerate(wb.worksheets, start=1):
                    if len(tables) >= max_tables:
                        break
                    rows = []
                    for r in ws.iter_rows(values_only=True):
                        rows.append(["" if v is None else str(v) for v in r])
                        if len(rows) > max_rows + 1:
                            break
                    tbl = _normalize_table(rows, f"Sheet: {ws.title}", idx, max_rows=max_rows)
                    if tbl:
                        if ws.max_row and ws.max_row - 1 > tbl["total_rows"]:
                            tbl["total_rows"] = ws.max_row - 1
                            tbl["truncated"] = True
                        tables.append(tbl)
            finally:
                wb.close()

        elif ext in ("csv", "tsv"):
            with open(path, newline="", encoding="utf-8-sig", errors="replace") as f:
                sample = f.read(8192)
                f.seek(0)
                try:
                    dialect = csv.Sniffer().sniff(sample)
                except csv.Error:
                    dialect = "excel-tab" if ext == "tsv" else "excel"
                reader = csv.reader(f, dialect)
                rows = []
                total = 0
                for r in reader:
                    total += 1
                    if len(rows) <= max_rows + 1:
                        rows.append(r)
                tbl = _normalize_table(rows, os.path.basename(path), 1, max_rows=max_rows)
                if tbl:
                    tbl["total_rows"] = max(0, total - 1)
                    tbl["truncated"] = tbl["total_rows"] > max_rows
                    tables.append(tbl)

        elif ext == "docx":
            import docx

            doc = docx.Document(path)
            for idx, t in enumerate(doc.tables, start=1):
                if len(tables) >= max_tables:
                    break
                rows = [[c.text.strip() for c in r.cells] for r in t.rows]
                tbl = _normalize_table(rows, f"Table {idx}", idx, max_rows=max_rows)
                if tbl:
                    tables.append(tbl)

        elif ext == "pptx":
            from pptx import Presentation

            prs = Presentation(path)
            for idx, slide in enumerate(prs.slides, start=1):
                for shape in slide.shapes:
                    if len(tables) >= max_tables:
                        break
                    if shape.has_table:
                        rows = [[c.text.strip() for c in r.cells] for r in shape.table.rows]
                        title = f"Slide {idx} Table"
                        try:
                            if slide.shapes.title and slide.shapes.title.text:
                                title = f"Slide {idx}: {slide.shapes.title.text.strip()}"
                        except Exception:
                            pass
                        tbl = _normalize_table(rows, title, idx, max_rows=max_rows)
                        if tbl:
                            tables.append(tbl)

        elif ext == "pdf":
            tables = _extract_pdf_tables(path, max_tables=max_tables, max_rows=max_rows)
    except Exception as e:
        log.warning("table extraction failed for %s: %s", filename, e)

    return tables


def get_document_info(filename: str) -> dict | None:
    path = resolve_document_path(filename)
    if not path:
        return None
    ext = extension_of(path)
    base_name = os.path.basename(path)
    pages = 0
    if ext == "pdf":
        try:
            import pypdfium2 as pdfium

            pdf = pdfium.PdfDocument(path)
            try:
                pages = len(pdf)
            finally:
                pdf.close()
        except Exception:
            pages = 0
    elif ext == "pptx":
        try:
            from pptx import Presentation

            pages = len(Presentation(path).slides)
        except Exception:
            pages = 0
    elif ext in IMAGE_EXTENSIONS:
        pages = 1

    images = extract_document_images(base_name)
    tables = extract_document_tables(base_name, max_tables=12, max_rows=5)
    return {
        "filename": base_name,
        "ext": ext,
        "pages": pages,
        "can_render_pages": ext == "pdf" or ext in IMAGE_EXTENSIONS,
        "tables_count": len(tables),
        "images": images,
    }
