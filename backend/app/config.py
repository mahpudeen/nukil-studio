from __future__ import annotations

import os
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = os.environ.get("NUKIL_ENV_FILE") or str(PROJECT_ROOT / ".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ENV_FILE, extra="ignore")

    app_host: str = "127.0.0.1"
    app_port: int = 8000
    public_base_url: str = "https://content.nukil.my.id"
    studio_password: str = ""
    studio_reviewer_password: str = ""
    studio_session_days: int = 180

    data_dir: str = "./data"
    skills_dir: str = "/Users/mahpudeen/.gemini/config/skills"
    video_python: str = "/Users/mahpudeen/Documents/video/.venv/bin/python"

    llm_base_url: str = "https://www.nbytes.id/v1"
    llm_api_key: str = ""
    llm_model: str = "deepseek-v4.1-flash-hemat"
    llm_fallback_model: str = "deepseek-v4.1-flash-fast-hemat"

    llm_backup_base_url: str = "https://api.koboillm.com/v1"
    llm_backup_api_key: str = ""
    llm_backup_model: str = "gpt-6-luna"
    llm_backup_fallback_model: str = "gemini-2.5-flash"

    telegram_bot_token: str = ""
    telegram_chat_id: str = ""

    tiktok_client_key: str = ""
    tiktok_client_secret: str = ""
    tiktok_redirect_uri: str = ""
    tiktok_scopes: str = "user.info.basic,user.info.stats,video.list,video.publish"

    @property
    def resolved_tiktok_redirect_uri(self) -> str:
        if self.tiktok_redirect_uri.strip():
            return self.tiktok_redirect_uri.strip()
        return f"{self.public_base_url.rstrip('/')}/api/tiktok/callback"

    def youtube_config_dir(self, niche: str) -> Path:
        if niche not in ("podcast", "gaming"):
            raise ValueError(f"Niche tidak dikenal: {niche}")
        return Path.home() / ".config" / f"{niche}-youtube"

    def facebook_config_dir(self, niche: str) -> Path:
        if niche not in ("podcast", "gaming"):
            raise ValueError(f"Niche tidak dikenal: {niche}")
        return Path.home() / ".config" / f"{niche}-facebook"

    @property
    def data_path(self) -> Path:
        p = Path(self.data_dir)
        if not p.is_absolute():
            p = (PROJECT_ROOT / p).resolve()
        return p

    @property
    def db_path(self) -> Path:
        return self.data_path / "studio.db"

    @property
    def cookies_path(self) -> Path:
        return self.data_path / "cookies.txt"

    @property
    def projects_dir(self) -> Path:
        return self.data_path / "projects"

    @property
    def frontend_dist_dir(self) -> Path:
        return PROJECT_ROOT / "frontend" / "dist"

    def niche_scripts_dir(self, niche: str) -> Path:
        if niche not in ("podcast", "gaming"):
            raise ValueError(f"Niche tidak dikenal: {niche}")
        return Path(self.skills_dir) / niche / "scripts"

    def niche_references_path(self, niche: str) -> Path:
        if niche == "podcast":
            return Path(self.skills_dir) / "podcast" / "references" / "creators.json"
        if niche == "gaming":
            return Path(self.skills_dir) / "gaming" / "references" / "streamers.json"
        raise ValueError(f"Niche tidak dikenal: {niche}")

    def ensure_dirs(self) -> None:
        self.data_path.mkdir(parents=True, exist_ok=True)
        self.projects_dir.mkdir(parents=True, exist_ok=True)


settings = Settings()
