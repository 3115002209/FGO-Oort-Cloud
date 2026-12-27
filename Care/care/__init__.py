"""FGO: Oort Cloud 国服养成与羁绊保护。"""

from .settings import status, switches, update_settings


class EnhanceEntryError(RuntimeError):
    """The servant enhancement menu did not respond to any of the attempts."""


__all__ = ["status", "switches", "update_settings", "EnhanceEntryError"]
