"""
Enums and constants for the application.
"""
from enum import Enum


class MediaType(str, Enum):
    """Media types for journal entries."""
    IMAGE = "image"
    VIDEO = "video"
    AUDIO = "audio"
    UNKNOWN = "unknown"


class UploadStatus(str, Enum):
    """Upload status for media files."""
    PENDING = "pending"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"


class MoodCategory(str, Enum):
    """Mood categories."""
    POSITIVE = "positive"
    NEGATIVE = "negative"
    NEUTRAL = "neutral"


class PromptCategory(str, Enum):
    """Categories for journaling prompts."""
    # Self-awareness & emotional growth
    GRATITUDE = "gratitude"
    REFLECTION = "reflection"
    EMOTIONS = "emotions"
    MINDFULNESS = "mindfulness"
    SELF_DISCOVERY = "self_discovery"

    # Goals & productivity
    GOALS = "goals"
    PRODUCTIVITY = "productivity"
    GROWTH = "growth"  # personal/professional improvement

    # Relationships & connection
    RELATIONSHIPS = "relationships"
    FAMILY = "family"
    LOVE = "love"
    SOCIAL = "social"

    # Creativity & imagination
    CREATIVITY = "creativity"
    DREAMS = "dreams"
    MEMORIES = "memories"

    # Well-being
    SELF_CARE = "self_care"
    HEALTH = "health"
    SPIRITUALITY = "spirituality"

    # Misc / catch-all
    GENERAL = "general"


class Theme(str, Enum):
    """UI themes."""
    LIGHT = "light"
    DARK = "dark"
    AUTO = "auto"


class TokenType(str, Enum):
    """JWT token types."""
    ACCESS = "access"
    REFRESH = "refresh"


class UserRole(str, Enum):
    """User roles for authorization."""
    ADMIN = "admin"
    USER = "user"


class JournalColor(str, Enum):
    """Preset colors for journals."""
    RED = "#EF4444"
    ORANGE = "#F97316"
    AMBER = "#F59E0B"
    YELLOW = "#EAB308"
    LIME = "#84CC16"
    GREEN = "#22C55E"
    EMERALD = "#10B981"
    TEAL = "#14B8A6"
    CYAN = "#06B6D4"
    SKY = "#0EA5E9"
    BLUE = "#3B82F6"
    INDIGO = "#6366F1"
    VIOLET = "#8B5CF6"
    PURPLE = "#A855F7"
    FUCHSIA = "#D946EF"
    PINK = "#EC4899"
    ROSE = "#F43F5E"
    SLATE = "#64748B"
    GRAY = "#6B7280"
    ZINC = "#71717A"
    NEUTRAL = "#737373"
    STONE = "#78716C"


class GoalType(str, Enum):
    """Goal direction."""
    ACHIEVE = "achieve"
    AVOID = "avoid"


class GoalFrequency(str, Enum):
    """Goal frequency."""
    DAILY = "daily"
    WEEKLY = "weekly"
    MONTHLY = "monthly"


class GoalLogStatus(str, Enum):
    """Goal log status for a period."""
    SUCCESS = "success"
    FAIL = "fail"
    SKIPPED = "skipped"


class GoalLogSource(str, Enum):
    """Goal log origin."""
    AUTO = "auto"
    MANUAL = "manual"


class JobStatus(str, Enum):
    """Status for import/export jobs."""
    PENDING = "pending"
    RUNNING = "running"
    COMPLETED = "completed"
    PARTIAL = "partial"
    FAILED = "failed"
    CANCELLED = "cancelled"


class ImportSourceType(str, Enum):
    """Source types for imports."""
    JOURNIV = "journiv"
    MARKDOWN = "markdown"
    DAYONE = "dayone"
    IMMICH = "immich"
    DAYLIO = "daylio"


class ExportType(str, Enum):
    """Types of exports."""
    FULL = "full"  # Full user export
    JOURNAL = "journal"  # Single journal export


class ExportFormat(str, Enum):
    """Output format of an export, orthogonal to its scope (ExportType)."""
    JOURNIV = "journiv"  # data.json archive; the default, re-importable into Journiv
    MARKDOWN_VAULT = "markdown_vault"  # Markdown vault, openable in Obsidian
    PDF = "pdf"  # one PDF per journal; zipped when more than one


class SyncTargetType(str, Enum):
    """Kind of continuous Markdown Sync destination. Only FILESYSTEM ships."""
    FILESYSTEM = "filesystem"


class SyncMediaMode(str, Enum):
    """How Markdown Sync places media bytes in the vault."""
    COPY = "copy"  # default — independent byte copies, safe to edit/delete
    LINK_OR_COPY = "link_or_copy"  # opt-in: hardlink same-device, copy across devices
    NONE = "none"


class SyncDeletionMode(str, Enum):
    """What happens to a note/stub when its Journiv entity is deleted or leaves scope."""
    DELETE = "delete"
    ARCHIVE = "archive"  # move to Deleted/


class SyncSchedule(str, Enum):
    """User-chosen sync cadence, per SyncTarget."""
    MANUAL = "manual"
    EVERY_5_MIN = "every_5_min"
    EVERY_15_MIN = "every_15_min"
    HOURLY = "hourly"
    EVERY_6_HOURS = "every_6_hours"
    DAILY = "daily"


class SyncRunTrigger(str, Enum):
    """What caused a SyncRun to be created."""
    SCHEDULED = "scheduled"
    MANUAL = "manual"
    REBUILD = "rebuild"
    VERIFY = "verify"
    CONFIG_CHANGE = "config_change"


class SyncRunMode(str, Enum):
    """Whether a SyncRun trusts fingerprints (incremental), ignores them and
    re-renders everything (full), or trusts fingerprints but content-hashes
    every tracked file on disk to catch drift the fast stat-based check
    cannot see (verify)."""
    INCREMENTAL = "incremental"
    FULL = "full"
    VERIFY = "verify"


class SyncFileKind(str, Enum):
    """What role a tracked SyncTargetFile row plays in the vault."""
    NOTE = "note"
    MEDIA = "media"
    STUB = "stub"
    BASE = "base"
    README = "readme"


class SyncEntityKind(str, Enum):
    """Which Journiv table a tracked SyncTargetFile row represents, if any."""
    MOMENT = "moment"
    MEDIA = "media"
    PERSON = "person"
    TAG = "tag"
    JOURNAL = "journal"
    NONE = "none"
