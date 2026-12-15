"""
ZIP file handling utilities for import/export.

Handles creation and extraction of ZIP archives for data exports/imports.
"""
import gc
import json
import logging
import os
import shutil
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional

from app.core.config import settings
from app.core.logging_config import log_error, log_warning
from app.utils.import_export.media_handler import MediaHandler
from app.utils.import_export.temp_paths import get_import_temp_root

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class VaultZipEntry:
    """
    One file to place in a Markdown vault zip, at `path` (vault-relative).
    Exactly one of `content` (text: a note, stub, README, Journiv.base) or
    `source_path` (a media file to stream from disk) is set.
    """
    path: str
    content: Optional[str] = None
    source_path: Optional[Path] = None

DEFAULT_MAX_FILES = 50000


class ZipHandler:
    """
    Handles ZIP archive operations for import/export.

    Provides:
    - Creating ZIP archives with data and media files
    - Extracting ZIP archives safely
    - Validating ZIP contents
    """

    @staticmethod
    def _ensure_within_base_dir(extract_to: Path, base_temp_dir: Path) -> None:
        try:
            if not extract_to.is_relative_to(base_temp_dir):
                log_error(
                    "Extraction path outside allowed base directory",
                    extract_path=str(extract_to),
                    base_dir=str(base_temp_dir),
                )
                raise ValueError(
                    f"Extraction path must be within {base_temp_dir}, got {extract_to}"
                )
        except AttributeError:
            try:
                extract_to.relative_to(base_temp_dir)
            except ValueError:
                log_error(
                    "Extraction path outside allowed base directory",
                    extract_path=str(extract_to),
                    base_dir=str(base_temp_dir),
                )
                raise ValueError(
                    f"Extraction path must be within {base_temp_dir}, got {extract_to}"
                ) from None

    @staticmethod
    def prepare_extract_dir(extract_to: Path) -> None:
        """Validate and prepare the extraction directory."""
        base_temp_dir = get_import_temp_root().resolve()
        extract_to_resolved = extract_to.resolve()

        root_path = Path("/")
        home_path = Path.home()
        if (extract_to_resolved == root_path or
            extract_to_resolved == home_path or
            (os.name == "nt" and len(extract_to_resolved.parts) == 1 and extract_to_resolved.drive)):
            log_error(
                "Unsafe extraction path detected",
                extract_path=str(extract_to_resolved),
            )
            raise ValueError(f"Unsafe extraction path: {extract_to_resolved}")

        ZipHandler._ensure_within_base_dir(extract_to_resolved, base_temp_dir)

        if extract_to.exists():
            shutil.rmtree(extract_to)
        extract_to.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def safe_extract(
        zip_path: Path,
        extract_to: Path,
        *,
        allowed_extensions: Optional[Iterable[str]] = None,
        max_filename_length: int = 255,
        max_total_size_bytes: int = 500 * 1024 * 1024,  # Default 500MB
        max_files: int = DEFAULT_MAX_FILES,
    ) -> None:
        """
        Safely extract a ZIP file after validating entries.

        Using this method is preferred over extract_zip when precise control
        over allowed extensions and limits is needed.
        """
        with zipfile.ZipFile(zip_path, "r") as zipf:
            corrupt_file = zipf.testzip()
            if corrupt_file is not None:
                raise ValueError(f"ZIP file is corrupted: {corrupt_file}")

            total_size = sum(info.file_size for info in zipf.infolist())
            if total_size > max_total_size_bytes:
                raise ValueError(
                    f"ZIP too large: {total_size / (1024*1024):.1f}MB "
                    f"(max: {max_total_size_bytes / (1024*1024):.0f}MB)"
                )

            extract_root = extract_to.resolve()
            file_count = 0
            allowed_exts = {ext.lower() for ext in allowed_extensions} if allowed_extensions else None

            for info in zipf.infolist():
                if info.is_dir():
                    continue
                file_count += 1
                if file_count > max_files:
                    raise ValueError(f"ZIP contains too many files (max: {max_files})")
                if len(info.filename) > max_filename_length:
                    raise ValueError(f"Filename too long: {info.filename[:50]}...")

                # Normalize filename by stripping leading slashes (common in some ZIPs)
                normalized_filename = info.filename.lstrip("/")

                # Reject empty filenames
                if not normalized_filename:
                    raise ValueError(f"ZIP contains invalid empty filename: {info.filename}")

                # Check for path traversal
                if ".." in normalized_filename.split("/"):
                    raise ValueError(f"ZIP contains unsafe path: {info.filename}")
                if "\x00" in normalized_filename:
                    raise ValueError(f"ZIP contains invalid filename: {info.filename}")

                dest_path = (extract_to / normalized_filename).resolve()
                try:
                    dest_path.relative_to(extract_root)
                except ValueError:
                    raise ValueError(f"ZIP contains unsafe path: {info.filename}") from None

                if info.external_attr >> 16 & 0o170000 == 0o120000:
                    raise ValueError(f"ZIP contains symlink: {info.filename}")

                file_ext = os.path.splitext(normalized_filename.lower())[1]
                if allowed_exts is not None and file_ext and file_ext not in allowed_exts:
                    log_warning(
                        f"Skipping file with unsupported extension: {info.filename}",
                        filename=info.filename,
                        extension=file_ext,
                    )
                    continue

                dest_path.parent.mkdir(parents=True, exist_ok=True)
                # Extract with normalized filename
                info.filename = normalized_filename
                zipf.extract(info, extract_to)

    @staticmethod
    def create_export_zip(
        output_path: Path,
        data: Optional[Dict[str, Any]] = None,
        media_files: Optional[Dict[str, Path]] = None,
        data_filename: str = "data.json",
        data_file_path: Optional[Path] = None,
        cancellation_check: Optional[Callable[[], None]] = None,
    ) -> int:
        """
        Create a ZIP archive for export.

        Structure:
        ```
        export.zip
        ├── data.json          # Main export data
        └── media/             # Media files (if any)
            ├── {entry_id_1}/  # Organized by entry ID
            │   ├── {media_id_1}_{filename1}
            │   └── {media_id_2}_{filename2}
            └── {entry_id_2}/
                └── {media_id_3}_{filename3}
        ```

        Media files are organized by entry_id to maintain relationships
        and avoid filename conflicts. Each media file path format is:
        `{entry_id}/{media_id}_{sanitized_filename}`

        Args:
            output_path: Path for output ZIP file
            data: Export data (will be JSON serialized)
            media_files: Dictionary of {relative_path: source_file_path}
            data_filename: Name for the JSON data file
            cancellation_check: Optional callable invoked every few media files;
                whatever it raises propagates untouched so the caller can abandon
                a long archive. A partially written archive is deleted first.

        Returns:
            Total size of created ZIP file in bytes

        Raises:
            IOError: If ZIP creation fails
        """
        from app.utils.import_export.cancellation import JobCancelledError

        try:
            if data is None and data_file_path is None:
                raise ValueError("Either data or data_file_path must be provided")

            with zipfile.ZipFile(output_path, 'w', zipfile.ZIP_DEFLATED) as zipf:
                # Write JSON data
                if data_file_path:
                    zipf.write(data_file_path, arcname=data_filename)
                else:
                    json_str = json.dumps(data, indent=2, default=str)
                    zipf.writestr(data_filename, json_str)

                # Write media files
                if media_files:
                    for index, (relative_path, source_path) in enumerate(media_files.items()):
                        if cancellation_check is not None and index % 25 == 0:
                            cancellation_check()
                        if source_path.exists():
                            # Store in media/ subdirectory
                            archive_path = f"media/{relative_path}"
                            zipf.write(source_path, archive_path)
                        else:
                            log_warning(f"Media file not found: {source_path}", source_path=str(source_path))

            # Return file size
            return output_path.stat().st_size

        except JobCancelledError:
            # Not a failure: discard the half-written archive and let the caller
            # record the cancellation.
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        except Exception as e:
            log_error(e, output_path=str(output_path))
            raise IOError(f"ZIP creation failed: {e}") from e

    @staticmethod
    def create_vault_zip(
        output_path: Path,
        entries: Iterable[VaultZipEntry],
        cancellation_check: Optional[Callable[[], None]] = None,
    ) -> int:
        """
        Create a Markdown vault ZIP archive.

        Unlike `create_export_zip`, which is hardwired to `data.json` +
        `media/`, this streams an arbitrary vault tree: `entries` is consumed
        lazily so a caller can generate notes chunk-by-chunk without holding
        the whole vault in memory at once.

        Args:
            output_path: Path for the output ZIP file
            entries: Vault files to write, each either text content or a
                source file path to stream from disk
            cancellation_check: Optional callable invoked periodically so a
                long archive can be abandoned promptly when the job is
                cancelled. A partially written archive is deleted first.

        Returns:
            Total size of the created ZIP file in bytes
        """
        from app.utils.import_export.cancellation import JobCancelledError

        try:
            with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zipf:
                for index, entry in enumerate(entries):
                    if cancellation_check is not None and index % 25 == 0:
                        cancellation_check()
                    if entry.content is not None:
                        zipf.writestr(entry.path, entry.content)
                    elif entry.source_path is not None:
                        if entry.source_path.exists():
                            zipf.write(entry.source_path, entry.path)
                        else:
                            log_warning(
                                f"Vault media file not found: {entry.source_path}",
                                source_path=str(entry.source_path),
                            )

            return output_path.stat().st_size

        except JobCancelledError:
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        except Exception as e:
            log_error(e, output_path=str(output_path))
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise IOError(f"Vault ZIP creation failed: {e}") from e

    @staticmethod
    def create_files_zip(
        output_path: Path,
        files: Iterable[tuple[str, Path]],
        cancellation_check: Optional[Callable[[], None]] = None,
    ) -> int:
        """
        Zip files that already exist on disk under flat archive names.

        Simpler than `create_vault_zip`: the caller has already produced every
        file (e.g. one finished PDF per journal), so this only stores them.

        Args:
            output_path: Path for the output ZIP file
            files: (archive_name, source_path) pairs; names must be unique
            cancellation_check: Optional callable invoked before each file. A
                partially written archive is deleted first on cancellation.

        Returns:
            Total size of the created ZIP file in bytes
        """
        from app.utils.import_export.cancellation import JobCancelledError

        try:
            with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zipf:
                for archive_name, source_path in files:
                    if cancellation_check is not None:
                        cancellation_check()
                    zipf.write(source_path, archive_name)

            return output_path.stat().st_size

        except JobCancelledError:
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        except Exception as e:
            log_error(e, output_path=str(output_path))
            try:
                output_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise IOError(f"ZIP creation failed: {e}") from e

    @staticmethod
    def extract_zip(
        zip_path: Path,
        extract_to: Path,
        max_size_mb: int = 500,
        source_type: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Extract a ZIP archive safely.

        Args:
            zip_path: Path to ZIP file
            extract_to: Directory to extract to
            max_size_mb: Maximum allowed uncompressed size

        Returns:
            Dictionary with extraction info:
            {
                "data_file": Path to data file,
                "media_dir": Path to media directory,
                "total_size": Total extracted size in bytes,
                "file_count": Number of files extracted
            }

        Raises:
            ValueError: If ZIP is invalid or too large
            IOError: If extraction fails
        """
        try:
            # Use safe_extract for core extraction logic
            # This handles structure validation, size checks, and path normalization
            max_bytes = max_size_mb * 1024 * 1024
            ZipHandler.prepare_extract_dir(extract_to)
            ZipHandler.safe_extract(
                zip_path,
                extract_to,
                max_total_size_bytes=max_bytes,
                # extraction_zip allows all extensions by default for generic imports
                allowed_extensions=None
            )

            # Post-extraction: locate data files and gather stats
            # We need to open the zip again to get stats, or trust file system.
            # Using ZipFile to get accurate file count and original size.
            with zipfile.ZipFile(zip_path, 'r') as zipf:
                total_size = sum(info.file_size for info in zipf.infolist())
                file_count = len(zipf.infolist())

            # Find data file and media directory based on source type
            if source_type == "dayone":
                # Day One has various JSON files at root
                root_json_files = list(extract_to.glob("*.json"))
                data_file = root_json_files[0] if root_json_files else None
                media_dir = extract_to
            elif source_type == "daylio":
                data_file = extract_to / "backup.daylio"
                media_dir = extract_to / "assets"
            else:
                data_file = extract_to / "data.json"
                media_dir = extract_to / "media"

            if not data_file:
                raise ValueError(f"ZIP missing JSON data file (source: {source_type or 'journiv'})")

            if not data_file.exists():
                raise ValueError(f"Extracted data file not found: {data_file}")

            return {
                "data_file": data_file,
                "media_dir": media_dir if media_dir and media_dir.exists() else None,
                "total_size": total_size,
                "file_count": file_count
            }

        except ValueError:
            # Re-raise validation errors directly
            raise
        except Exception as e:
            log_error(e, zip_path=str(zip_path), extract_to=str(extract_to))
            raise IOError(f"Extraction failed: {e}") from e

    @staticmethod
    def validate_zip_structure(zip_path: Path, source_type: Optional[str] = None) -> Dict[str, Any]:
        """
        Validate ZIP file structure without extracting.

        Args:
            zip_path: Path to ZIP file
            source_type: Import source type ('journiv', 'dayone', etc.)

        Returns:
            Dictionary with validation results:
            {
                "valid": bool,
                "has_data_file": bool,
                "has_media": bool,
                "file_count": int,
                "total_size": int,
                "errors": List[str]
            }
        """
        result = {
            "valid": True,
            "has_data_file": False,
            "has_media": False,
            "file_count": 0,
            "total_size": 0,
            "errors": []
        }

        try:
            with zipfile.ZipFile(zip_path, 'r') as zipf:
                # Test ZIP integrity
                bad_file = zipf.testzip()
                if bad_file is not None:
                    result["valid"] = False
                    result["errors"].append(f"Corrupted file in ZIP: {bad_file}")
                    return result

                # Check contents
                file_list = zipf.namelist()
                # Normalize filenames to handle leading slashes (consistent with safe_extract)
                normalized_file_list = [f.lstrip("/") for f in file_list]
                result["file_count"] = len(file_list)
                result["total_size"] = sum(info.file_size for info in zipf.infolist())

                # Check for data file based on source type
                if source_type == "dayone":
                    # Day One exports have .json files at root (e.g., Del1.json, MyJournal.json)
                    # Check for any .json file at root level (not in subdirectories)
                    root_json_files = [f for f in normalized_file_list if f.endswith(".json") and "/" not in f]
                    if root_json_files:
                        result["has_data_file"] = True
                    else:
                        result["valid"] = False
                        result["errors"].append("Missing JSON file at root (Day One format expects JournalName.json)")
                elif source_type == "daylio":
                    if "backup.daylio" in normalized_file_list:
                        result["has_data_file"] = True
                    else:
                        result["valid"] = False
                        result["errors"].append("Missing backup.daylio file at root (Daylio format)")
                else:
                    # Journiv exports have data.json
                    if "data.json" in normalized_file_list:
                        result["has_data_file"] = True
                    else:
                        result["valid"] = False
                        result["errors"].append("Missing data.json file")

                # Check for media directory
                if source_type == "dayone":
                    # Day One has photos/ and videos/ directories
                    media_files = [f for f in normalized_file_list if f.startswith("photos/") or f.startswith("Photos/") or f.startswith("videos/") or f.startswith("Videos/")]
                elif source_type == "daylio":
                    media_files = [f for f in normalized_file_list if f.lower().startswith("assets/")]
                else:
                    # Journiv has media/ directory
                    media_files = [f for f in normalized_file_list if f.startswith("media/")]
                result["has_media"] = len(media_files) > 0

                # Check for path traversal
                for filename in file_list:
                    # Normalize filename by checking against stripped version
                    normalized = filename.lstrip("/")
                    if ".." in normalized.split("/"):
                        result["valid"] = False
                        result["errors"].append(f"Unsafe path in ZIP: {filename}")

        except zipfile.BadZipFile as e:
            result["valid"] = False
            result["errors"].append(f"Invalid ZIP file: {e}")
        except (OSError, PermissionError, FileNotFoundError) as e:
            result["valid"] = False
            error_msg = f"File system error: {e}"
            result["errors"].append(error_msg)
            log_error(e, zip_path=str(zip_path), context="zip_validation_file_system_error")
        except RuntimeError as e:
            result["valid"] = False
            error_msg = f"Runtime error during validation: {e}"
            result["errors"].append(error_msg)
            log_error(e, zip_path=str(zip_path), context="zip_validation_runtime_error")
        except Exception as e:
            result["valid"] = False
            error_msg = f"Validation error: {e}"
            result["errors"].append(error_msg)
            log_error(e, zip_path=str(zip_path), context="zip_validation_unexpected_error")

        return result

    @staticmethod
    def stream_extract(
        zip_path: Path,
        extract_to: Path,
        media_dest: Optional[Path] = None,
        max_size_mb: int = 500,
        validate_media: bool = True,
        progress_callback: Optional[Callable[[int, int], None]] = None,
        source_type: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Extract ZIP file one entry at a time (memory-efficient).

        Memory usage: O(largest_individual_file), NOT O(total_zip_size)

        This method is identical to extract_zip() but extracts files
        individually instead of calling extractall(). This prevents
        memory spikes with large ZIP files.

        Zero-Copy Strategy:
        If media_dest is provided, media files are written directly to
        the destination (e.g., /data/media/{user_id}/) instead of temp
        directory. This eliminates redundant copy operations.

        Args:
            zip_path: Path to ZIP file
            extract_to: Directory to extract data.json to (temp directory)
            media_dest: Optional direct destination for media files (zero-copy)
            max_size_mb: Maximum allowed uncompressed size
            validate_media: Validate media types using libmagic (default: True)
            progress_callback: Optional callback(current, total) for progress

        Returns:
            Same as extract_zip()

        Raises:
            ValueError: If ZIP is invalid or too large
            IOError: If extraction fails
        """
        try:
            with zipfile.ZipFile(zip_path, 'r') as zipf:
                # Same validation as extract_zip()
                if zipf.testzip() is not None:
                    raise ValueError("ZIP file is corrupted")

                # Check total size
                total_size = sum(info.file_size for info in zipf.infolist())
                max_bytes = max_size_mb * 1024 * 1024

                if total_size > max_bytes:
                    raise ValueError(
                        f"ZIP too large: {total_size / (1024*1024):.1f}MB "
                        f"(max: {max_size_mb}MB)"
                    )

                # Ensure extract_to exists and is safe
                ZipHandler.prepare_extract_dir(extract_to)

                # Get file list
                entries = zipf.infolist()
                total_files = len(entries)

                # Track warnings during extraction
                warnings = []
                warning_categories = {}

                # Extract files one by one
                for idx, info in enumerate(entries, start=1):
                    # Skip directory entries
                    if info.is_dir():
                        continue

                    # Normalize filename
                    normalized_filename = info.filename.lstrip("/")

                    # Security checks (consistent with safe_extract)
                    if "\x00" in normalized_filename:
                        raise ValueError(f"ZIP contains invalid filename: {info.filename}")

                    if info.external_attr >> 16 & 0o170000 == 0o120000:
                        raise ValueError(f"ZIP contains symlink: {info.filename}")

                    # Determine if this is a media file (using normalized name)
                    if source_type == "dayone":
                        is_media_file = any(normalized_filename.lower().startswith(p) for p in ["photos/", "videos/"])
                    elif source_type == "daylio":
                        is_media_file = normalized_filename.lower().startswith("assets/")
                    else:
                        is_media_file = normalized_filename.startswith("media/")

                    # Choose destination based on zero-copy strategy
                    if is_media_file and media_dest:
                        # Zero-copy: Write directly to final destination
                        # Extract to media_dest preserving structure
                        target_dir = media_dest

                        if source_type == "dayone":
                            # For Day One, preserve photos/ or videos/ directories
                            relative_path = Path(normalized_filename)
                        elif source_type == "daylio":
                            relative_path = Path(normalized_filename)
                        else:
                            relative_path = Path(normalized_filename).relative_to("media")

                        target_path = (media_dest / relative_path).resolve()
                    else:
                        # Extract data.json and other files to temp
                        target_dir = extract_to
                        target_path = (extract_to / normalized_filename).resolve()

                    # Path traversal check
                    try:
                        target_path.relative_to(target_dir.resolve())
                    except ValueError:
                        raise ValueError(f"ZIP contains unsafe path: {info.filename}") from None

                    # Extract single file to appropriate destination
                    target_path.parent.mkdir(parents=True, exist_ok=True)
                    with zipf.open(info) as source:
                        with open(target_path, 'wb') as dest:
                            shutil.copyfileobj(source, dest)

                    # Validate media files using centralized MediaHandler
                    if is_media_file and validate_media:
                        allowed_extensions = settings.allowed_file_extensions
                        if source_type == "daylio":
                            allowed_extensions = list(allowed_extensions or []) + [""]
                        validation_result = MediaHandler.validate_media(
                            target_path,
                            max_size_mb=max_size_mb,
                            allowed_types=settings.allowed_media_types,
                            allowed_extensions=allowed_extensions,
                        )

                        is_valid, mime_type, category, error_msg = validation_result

                        if not is_valid:
                            warning_msg = f"Media validation failed for {info.filename}: {error_msg}"
                            log_warning(
                                warning_msg,
                                filename=info.filename,
                                mime_type=mime_type,
                                category=category,
                                error=error_msg,
                                context="stream_extract_validation_failed"
                            )
                            warnings.append(warning_msg)

                            # Categorize warnings using structured metadata
                            cat_map = {
                                "size": "Skipped due to size",
                                "format": "Skipped due to format",
                                "extension": "Skipped due to extension",
                                "not_found": "Skipped (not found)",
                                "error": "Skipped (error)"
                            }
                            display_category = cat_map.get(category, f"Skipped ({category})")
                            warning_categories[display_category] = warning_categories.get(display_category, 0) + 1

                            # (2) Remove invalid file immediately
                            try:
                                if target_path.exists():
                                    target_path.unlink()
                                    logger.info(f"Deleted invalid media file: {target_path}")
                            except Exception:
                                # Log but don't fail the whole extraction for a cleanup error
                                logger.exception(
                                    f"Failed to delete invalid media file {target_path}"
                                )

                    # Report progress
                    if progress_callback:
                        progress_callback(idx, total_files)

                    # Explicit garbage collection hint for large files
                    # Python's GC will clean up extracted file buffers
                    if idx % 100 == 0:  # Every 100 files
                        gc.collect()

                # Return same structure as extract_zip()
                if source_type == "dayone":
                    root_json_files = list(extract_to.glob("*.json"))
                    data_file = root_json_files[0] if root_json_files else None
                    media_dir = extract_to
                elif source_type == "daylio":
                    data_file = extract_to / "backup.daylio"
                    media_dir = extract_to / "assets"
                else:
                    data_file = extract_to / "data.json"
                    media_dir = extract_to / "media"

                if media_dest and media_dest.exists():
                    media_dir = media_dest

                if not data_file:
                    raise ValueError(f"ZIP missing JSON data file (source: {source_type or 'journiv'})")

                if not data_file.exists():
                    raise ValueError(f"Extracted data file not found: {data_file}")

                return {
                    "data_file": data_file,
                    "media_dir": media_dir if media_dir and media_dir.exists() else None,
                    "total_size": total_size,
                    "file_count": len(entries),
                    "warnings": warnings,
                    "warning_categories": warning_categories,
                }

        except ValueError:
            # Propagate validation errors directly (e.g. size limit, unsafe path)
            raise
        except zipfile.BadZipFile as e:
            raise ValueError(f"Invalid ZIP file: {e}") from e
        except Exception as e:
            log_error(e, zip_path=str(zip_path), extract_to=str(extract_to))
            raise IOError(f"Extraction failed: {e}") from e

    @staticmethod
    def list_zip_contents(zip_path: Path) -> List[str]:
        """
        List all files in a ZIP archive.

        Args:
            zip_path: Path to ZIP file

        Returns:
            List of file paths in the ZIP

        Raises:
            ValueError: If ZIP is invalid
        """
        try:
            with zipfile.ZipFile(zip_path, 'r') as zipf:
                return zipf.namelist()
        except zipfile.BadZipFile as e:
            raise ValueError(f"Invalid ZIP file: {e}") from e
