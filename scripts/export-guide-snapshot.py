#!/usr/bin/env python3
"""Export a sanitized, offline snapshot of local EndProtocol caches for the mask guide.

What it reads:
  - Non-secret fields from the local app data dir (`app_config.json`, cached
    `card_detail.json`, `player_binding.json`, `arknights/*.json`, `gacha_records/*.json`,
    `wiki_debug` metadata and `image_cache/` files).
  - Public official launcher notice/banner/background payloads (`launcher.hypergryph.com`)
    and public static images from `hycdn.cn` that are not already cached locally.
    NEVER reads OS credential store, `secrets.enc`, cookies, creds or tokens.

What it writes:
  - Compressed local WebP assets under `public/assets/guide-snapshot/` (neutral avatar
    filenames with no raw role/user IDs).
  - A single typed-by-consumer JSON payload at `src/data/guide-snapshot.json` with player
    nicknames pseudonymized to fictional handles and role/user IDs mapped to synthetic IDs.
  - Refuses to write the JSON if any secret-shaped key, local user path, phone number,
    raw player handle/ID leak or missing bundled image reference is detected.

Requirements: Python 3.10+ and Pillow (`python -m pip install pillow`).
Usage:
  python scripts/export-guide-snapshot.py
  python scripts/export-guide-snapshot.py --offline   # only local caches, no HTTP at all
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import html
import io
import json
import os
import re
import shutil
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

try:
    from PIL import Image, ImageOps
except ImportError as exc:  # pragma: no cover
    raise SystemExit("Pillow is required: python -m pip install pillow") from exc

APP_DIR_NAME = "cn.msk-network.endprotocol"
PUBLIC_PREFIX = "/assets/guide-snapshot"

CACHE_SUBDIR_PRIORITY = [
    "avatars",
    "skill_icons",
    "weapon_icons",
    "equip_icons",
    "illustrations",
    "attendance",
    "gem_icons",
    "item_icons",
    "achv_icons",
    "misc",
]

FORBIDDEN_EXACT_KEYS = {
    "cred",
    "hytoken",
    "password",
    "phone",
    "device_token",
    "did",
    "did_cache",
    "cookie",
    "cookies",
    "secret",
    "secrets",
    "sign",
    "u8_token",
    "u8token",
    "authorization",
    "birthday",
    "hgid",
}

SAFE_KEY_ALLOWLIST = {
    "secretary",  # 看板干员字段，不是 secret
    "u8authorized",
    "skland_account_bound",
}

PHONE_RE = re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)")


def default_app_data_dir() -> Path:
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return Path(local) / APP_DIR_NAME
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return Path(xdg) / APP_DIR_NAME
    return Path.home() / ".local" / "share" / APP_DIR_NAME


def load_json(path: Path, default: Any = None) -> Any:
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return default


def is_forbidden_key(key: str) -> bool:
    lk = key.lower()
    if lk in SAFE_KEY_ALLOWLIST:
        return False
    if lk in FORBIDDEN_EXACT_KEYS:
        return True
    return any(token in lk for token in ("token", "cred", "hytoken", "cookie", "secret", "password"))


def clean_tree(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            k: clean_tree(v)
            for k, v in value.items()
            if not is_forbidden_key(str(k))
        }
    if isinstance(value, list):
        return [clean_tree(v) for v in value]
    return value


# Arknights operator names used as fictional player handles (never derived from the real handle).
# Index 0 is the default pseudonym used for the primary/default user handle and avatar.
NICKNAME_ALIAS_POOL = ["Mon3tr", "凯尔希", "能天使", "德克萨斯", "银灰", "陈"]
# charId for each operator alias so pseudonymous handles also show that operator's portrait.
OPERATOR_ALIAS_CHAR_IDS = {
    "Mon3tr": "char_4179_monstr",
    "凯尔希": "char_003_kalts",
    "能天使": "char_103_angel",
    "德克萨斯": "char_102_texas",
    "银灰": "char_172_svrast",
    "陈": "char_010_chen",
}
DASH_TAB_NAME_POOL = ["综合概览", "主力日常", "专项收藏"]


def apply_operator_avatars(result: dict[str, Any], operator_avatars: dict[str, str]) -> None:
    """Point every pseudonymized player avatar at the matching operator's local portrait."""

    def avatar_for(nickname: Any) -> str | None:
        if not isinstance(nickname, str) or not nickname.strip():
            return None
        base = nickname.split("#", 1)[0].strip()
        return operator_avatars.get(base)

    for acc in result.get("accounts") or []:
        av = avatar_for(acc.get("nickname"))
        if av:
            acc["avatar"] = av
    for entry in result.get("sklandAccounts") or []:
        av = avatar_for(entry.get("nickname"))
        if av:
            entry["avatar"] = av
    for group in result.get("accountGroups") or []:
        av = avatar_for(group.get("nickname"))
        if av:
            group["avatar"] = av
        for rkey in ("roles", "unboundRoles"):
            for role in group.get(rkey) or []:
                rav = avatar_for(role.get("nickname"))
                if rav:
                    role["avatarUrl"] = rav
    ef_base = result.get("endfield", {}).get("base")
    if isinstance(ef_base, dict):
        av = avatar_for(ef_base.get("name"))
        if av:
            ef_base["avatarUrl"] = av
    for info in (result.get("arknights", {}).get("byRoleId") or {}).values():
        status = info.get("status") or {}
        av = avatar_for(status.get("name"))
        if av:
            info["avatarUrl"] = av


def _synthetic_numeric_id(length: int, index: int, prefix_digit: str, taken: set[str]) -> str:
    """Same digit-length pseudonym so monospaced ID layouts do not shift."""
    candidate = int(f"{prefix_digit}{'0' * (length - 1)}") + index
    while True:
        text = str(candidate).zfill(length)
        if len(text) == length and text not in taken:
            return text
        candidate += 1


def desensitize_personal_data(
    snapshot: dict[str, Any],
    out_assets: Path,
    rename_files: bool = True,
    operator_avatars: dict[str, str] | None = None,
) -> tuple[dict[str, Any], set[str], set[str], dict[Path, Path]]:
    """Pseudonymize player nicknames, role IDs / UIDs and Skland user IDs, and strip IDs from avatar filenames.

    Game-owned data (character names, medal names, pool names, item icons, official notices)
    is intentionally left untouched.

    Returns ``(snapshot, forbidden_substrings, forbidden_numbers, renamed_resolved_paths)``:
    - ``forbidden_substrings``: lowercase handle fragments that must never reappear in JSON;
    - ``forbidden_numbers``: raw numeric role IDs / user IDs that must never reappear as whole numbers;
    - ``renamed_resolved_paths``: old resolved file Path -> new resolved Path for `pipeline.used_paths`.
    """
    accounts = snapshot.get("accounts") or []

    # 1. Role IDs (also used as Arknights uid / map keys / roleId lists).
    raw_role_ids: set[str] = set()
    for a in accounts:
        rid = str(a.get("id") or "")
        if rid.isdigit():
            raw_role_ids.add(rid)
    for section in ("arknights", "gacha", "attendance"):
        by_role = (snapshot.get(section) or {}).get("byRoleId") or {}
        for k in by_role.keys():
            ks = str(k)
            if ks.isdigit():
                raw_role_ids.add(ks)

    role_map: dict[str, str] = {}
    by_len: dict[int, list[str]] = {}
    for rid in sorted(raw_role_ids):
        by_len.setdefault(len(rid), []).append(rid)
    for length, ids in by_len.items():
        for idx, rid in enumerate(ids, start=1):
            role_map[rid] = _synthetic_numeric_id(length, idx, "1", raw_role_ids)

    # 2. Skland parent userIds.
    raw_user_ids: set[str] = set()
    for a in accounts:
        uid = str(a.get("userId") or "")
        if uid.isdigit():
            raw_user_ids.add(uid)
    for key in ("sklandAccounts", "accountGroups"):
        for entry in snapshot.get(key) or []:
            uid = str(entry.get("userId") or "")
            if uid.isdigit():
                raw_user_ids.add(uid)

    user_map: dict[str, str] = {}
    by_len_u: dict[int, list[str]] = {}
    for uid in sorted(raw_user_ids):
        by_len_u.setdefault(len(uid), []).append(uid)
    for length, ids in by_len_u.items():
        for idx, uid in enumerate(ids, start=1):
            user_map[uid] = _synthetic_numeric_id(length, idx, "9", raw_user_ids | set(role_map.values()))

    # 3. Player nicknames: group by base before '#' so e.g. Foo / foo#1234 share one alias.
    raw_nicknames: set[str] = set()

    def collect_nick(val: Any) -> None:
        if isinstance(val, str) and val.strip():
            raw_nicknames.add(val.strip())

    for a in accounts:
        collect_nick(a.get("nickname"))
    for entry in snapshot.get("sklandAccounts") or []:
        collect_nick(entry.get("nickname"))
    for group in snapshot.get("accountGroups") or []:
        collect_nick(group.get("nickname"))
        for rkey in ("roles", "unboundRoles"):
            for r in group.get(rkey) or []:
                collect_nick(r.get("nickname"))
    for info in (snapshot.get("arknights") or {}).get("byRoleId", {}).values():
        collect_nick((info.get("status") or {}).get("name"))
    ef_base = snapshot.get("endfield", {}).get("base", {})
    raw_ef_base_name = str(ef_base.get("name") or "")
    collect_nick(raw_ef_base_name)
    raw_status_names = {
        rid: str((info.get("status") or {}).get("name") or "")
        for rid, info in (snapshot.get("arknights") or {}).get("byRoleId", {}).items()
    }

    base_to_alias: dict[str, str] = {}
    base_to_tag: dict[str, str] = {}
    for b_idx, base_lower in enumerate(sorted({n.split("#", 1)[0].strip().lower() for n in raw_nicknames if n.split("#", 1)[0].strip()})):
        pool_name = NICKNAME_ALIAS_POOL[b_idx % len(NICKNAME_ALIAS_POOL)]
        if b_idx >= len(NICKNAME_ALIAS_POOL):
            pool_name = f"{pool_name}{b_idx // len(NICKNAME_ALIAS_POOL) + 1}"
        base_to_alias[base_lower] = pool_name
        base_to_tag[base_lower] = f"{2048 + b_idx * 251:04d}"

    def map_nick(raw: str) -> str:
        clean = raw.strip()
        if not clean:
            return ""
        base_lower = clean.split("#", 1)[0].strip().lower()
        alias = base_to_alias.get(base_lower, "Mon3tr")
        if "#" in clean:
            return f"{alias}#{base_to_tag.get(base_lower, '2048')}"
        return alias

    # 4. Neutral avatar filenames for any account/skland avatar path containing raw IDs.
    path_map: dict[str, str] = {}
    renamed_resolved: dict[Path, Path] = {}
    avatar_urls: set[str] = set()

    def collect_avatar(v: Any) -> None:
        if isinstance(v, str) and v.startswith(f"{PUBLIC_PREFIX}/avatars/"):
            avatar_urls.add(v)

    def walk_collect(v: Any) -> None:
        if isinstance(v, dict):
            for val in v.values():
                walk_collect(val)
        elif isinstance(v, list):
            for val in v:
                walk_collect(val)
        else:
            collect_avatar(v)

    walk_collect(snapshot)
    raw_id_list = sorted(raw_role_ids | raw_user_ids, key=lambda s: -len(s))
    counters = {"skland": 0, "role": 0}
    planned_targets: set[Path] = set()

    for old_url in sorted(avatar_urls):
        old_name = old_url.rsplit("/", 1)[-1]
        has_raw_id = any(
            re.search(rf"(?<!\d){re.escape(num)}(?!\d)", old_name) for num in raw_id_list
        )
        needs_rename = has_raw_id or bool(re.match(r"^(?:ef-role|ak-role|skland)-\d+-", old_name))
        if not needs_rename:
            continue
        kind = "skland" if old_name.startswith("skland-") else "role"
        while True:
            counters[kind] += 1
            new_name = f"{kind}-avatar-{counters[kind]}.webp"
            candidate = out_assets / "avatars" / new_name
            if candidate.resolve() not in planned_targets and (not candidate.exists() or candidate == out_assets / "avatars" / old_name):
                break
        planned_targets.add(candidate.resolve())
        path_map[old_url] = f"{PUBLIC_PREFIX}/avatars/{new_name}"
        if rename_files:
            old_path = out_assets / "avatars" / old_name
            new_path = candidate
            if old_path.is_file() and old_path.resolve() != new_path.resolve():
                new_path.parent.mkdir(parents=True, exist_ok=True)
                old_path.replace(new_path)
                renamed_resolved[old_path.resolve()] = new_path.resolve()

    # 5. Rewrite the tree (IDs, nicknames, avatar URLs, byRoleId keys).
    def transform(node: Any, key: str | None = None, is_role_map: bool = False) -> Any:
        if isinstance(node, dict):
            out: dict[str, Any] = {}
            for k, v in node.items():
                nk = role_map.get(k, k) if is_role_map else k
                out[nk] = transform(v, key=k, is_role_map=(k == "byRoleId"))
            return out
        if isinstance(node, list):
            return [transform(x, key=key) for x in node]
        if isinstance(node, str):
            if node in path_map:
                return path_map[node]
            if key == "userId" and node in user_map:
                return user_map[node]
            if node in role_map:
                return role_map[node]
            if key == "nickname":
                return map_nick(node)
        return node

    result = transform(snapshot)

    # Explicit player-name fields that use `name` rather than `nickname` (game `name` fields stay intact).
    result["endfield"]["base"]["name"] = map_nick(raw_ef_base_name)
    result_ak_by_role = result.get("arknights", {}).get("byRoleId", {})
    orig_ak_by_role = snapshot.get("arknights", {}).get("byRoleId", {})
    for orig_rid, raw_name in raw_status_names.items():
        if not raw_name:
            continue
        mapped_key = role_map.get(orig_rid, orig_rid)
        if mapped_key in result_ak_by_role and "status" in result_ak_by_role[mapped_key]:
            result_ak_by_role[mapped_key]["status"]["name"] = map_nick(raw_name)
    # Referenced game-side roleId inside status.
    for orig_rid in orig_ak_by_role:
        mapped_key = role_map.get(orig_rid, orig_rid)
        status_obj = result_ak_by_role.get(mapped_key, {}).get("status")
        if status_obj and isinstance(status_obj.get("uid"), str):
            status_obj["uid"] = role_map.get(status_obj["uid"], status_obj["uid"])

    # 6. Dashboard tab IDs (user UUIDs) and user-named tabs -> neutral labels.
    dash = result.get("dashboard") or {}
    orig_dash = snapshot.get("dashboard") or {}
    orig_active_tab = orig_dash.get("activeTabId")
    mapped_active_tab = dash.get("activeTabId")
    for idx, tab in enumerate(dash.get("tabs") or []):
        new_tab_id = f"guide-tab-{idx + 1:02d}"
        orig_tab = (orig_dash.get("tabs") or [None] * 999)[idx]
        orig_tab_id = orig_tab.get("id") if isinstance(orig_tab, dict) else None
        if orig_active_tab and orig_tab_id == orig_active_tab:
            mapped_active_tab = new_tab_id
        tab["id"] = new_tab_id
        tab["name"] = DASH_TAB_NAME_POOL[idx % len(DASH_TAB_NAME_POOL)]
        tab["tags"] = []
    if dash.get("tabs"):
        dash["activeTabId"] = mapped_active_tab or dash["tabs"][0]["id"]

    # 7. Match each operator-named pseudonym with that operator's local portrait.
    if operator_avatars:
        apply_operator_avatars(result, operator_avatars)

    forbidden_literals = {b for b in base_to_alias.keys() if len(b) >= 3}
    forbidden_numbers = raw_role_ids | raw_user_ids
    return result, forbidden_literals, forbidden_numbers, renamed_resolved


def slugify(text: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "-", text).strip("-")
    return cleaned[:40] or "img"


def http_get(url: str, timeout: int = 18) -> bytes | None:
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) EndProtocol-GuideSnapshot/1.0",
        "Accept": "*/*",
    }
    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except Exception as exc:
        print(f"  [warn] download failed: {url[:100]} -> {exc}")
        return None


class AssetPipeline:
    def __init__(self, app_data: Path, out_dir: Path, offline: bool) -> None:
        self.app_data = app_data
        self.out_dir = out_dir
        self.offline = offline
        self.cache_dir = app_data / "image_cache"
        self.cache_by_name: dict[str, Path] = {}
        self.cache_by_lower_name: dict[str, Path] = {}
        self.memo: dict[str, dict[str, Any]] = {}
        self.used_paths: set[Path] = set()
        self.http_count = 0
        self.local_count = 0
        self.fail_count = 0
        self._index_local_cache()

    def _index_local_cache(self) -> None:
        for sub in CACHE_SUBDIR_PRIORITY:
            folder = self.cache_dir / sub
            if not folder.is_dir():
                continue
            for f in folder.iterdir():
                if f.is_file():
                    self.cache_by_name.setdefault(f.name, f)
                    self.cache_by_lower_name.setdefault(f.name.lower(), f)

    @staticmethod
    def url_basename(url: str) -> str:
        no_query = url.split("?", 1)[0].split("#", 1)[0]
        return no_query.rsplit("/", 1)[-1]

    def find_local_file(self, source: str) -> Path | None:
        if not source:
            return None
        p = Path(source)
        try:
            if p.is_absolute() and p.is_file():
                return p
        except OSError:
            pass
        raw_name = self.url_basename(source)
        decoded_name = urllib.parse.unquote(raw_name)
        for name in (raw_name, decoded_name):
            hit = self.cache_by_name.get(name) or self.cache_by_lower_name.get(name.lower())
            if hit is not None:
                return hit
        return None

    def bytes_for(self, source: str) -> bytes | None:
        local = self.find_local_file(source)
        if local is not None:
            try:
                self.local_count += 1
                return local.read_bytes()
            except OSError:
                pass
        if source.startswith("data:image") and "," in source:
            try:
                return base64.b64decode(source.split(",", 1)[1])
            except Exception:
                return None
        # Backend sometimes stores a local path inside `avatar.base64`; handle genuine base64 too.
        if source and not source.startswith("http") and len(source) > 400 and ":\\" not in source and "/" not in source[:3]:
            try:
                return base64.b64decode(source)
            except Exception:
                pass
        if self.offline or not source.startswith("http"):
            return None
        raw = http_get(source)
        if raw:
            self.http_count += 1
        return raw

    def convert(
        self,
        source: str | None,
        group: str,
        max_side: int | tuple[int, int],
        quality: int = 80,
        hint: str = "asset",
    ) -> dict[str, Any] | None:
        if not source:
            return None
        key = f"{group}|{max_side}|{source}"
        if key in self.memo:
            return self.memo[key]
        digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]
        filename = f"{slugify(hint)}-{digest}.webp"
        target_dir = self.out_dir / group
        target = target_dir / filename
        public_url = f"{PUBLIC_PREFIX}/{group}/{filename}"

        # Idempotent reuse: deterministic filename already on disk -> read header size only.
        if target.is_file():
            try:
                with Image.open(target) as existing:
                    w, h = existing.size
                self.used_paths.add(target.resolve())
                info = {"url": public_url, "w": int(w), "h": int(h)}
                self.memo[key] = info
                return info
            except Exception:
                pass

        raw = self.bytes_for(source)
        if not raw:
            self.fail_count += 1
            self.memo[key] = None
            return None
        try:
            im = Image.open(io.BytesIO(raw))
            im = ImageOps.exif_transpose(im)
            has_alpha = "A" in im.getbands() or (im.mode == "P" and "transparency" in im.info)
            im = im.convert("RGBA" if has_alpha else "RGB")
            max_wh = (max_side, max_side) if isinstance(max_side, int) else max_side
            im.thumbnail(max_wh, Image.Resampling.LANCZOS)
            target_dir.mkdir(parents=True, exist_ok=True)
            im.save(target, format="WEBP", quality=quality, method=4)
            self.used_paths.add(target.resolve())
            info = {
                "url": public_url,
                "w": int(im.width),
                "h": int(im.height),
            }
            self.memo[key] = info
            return info
        except Exception as exc:
            print(f"  [warn] image convert failed ({hint}): {exc}")
            self.fail_count += 1
            self.memo[key] = None
            return None

    def url(
        self,
        source: str | None,
        group: str,
        max_side: int | tuple[int, int],
        quality: int = 80,
        hint: str = "asset",
    ) -> str:
        info = self.convert(source, group, max_side, quality, hint)
        return info["url"] if info else ""


def fetch_launcher_bundle(appcode: str, channel: str = "1", sub_channel: str = "1") -> dict[str, Any]:
    endpoint = "https://launcher.hypergryph.com/api/proxy/web/batch_proxy"
    kinds = ["get_banner", "get_announcement", "get_sidebar", "get_main_bg_image"]
    proxy_reqs = []
    for kind in kinds:
        req_key = f"{kind}_req"
        proxy_reqs.append(
            {
                "kind": kind,
                req_key: {
                    "appcode": appcode,
                    "language": "zh-cn",
                    "channel": channel,
                    "sub_channel": sub_channel,
                    "platform": "Windows",
                    "source": "launcher",
                },
            }
        )
    body = json.dumps({"seq": "5", "proxy_reqs": proxy_reqs}).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "EndProtocol-GuideSnapshot/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"  [warn] launcher notice fetch failed ({appcode}): {exc}")
        return {}


def parse_launcher_bundle(raw: dict[str, Any], pipeline: AssetPipeline, game: str, offline: bool) -> dict[str, Any]:
    banners: list[dict[str, Any]] = []
    cat_map: dict[str, dict[str, Any]] = {}
    category_order: list[str] = []
    sidebar_media: list[str] = []
    bg_source = ""

    for rsp in raw.get("proxy_rsps", []) or []:
        kind = rsp.get("kind")
        if kind == "get_banner":
            for b in rsp.get("get_banner_rsp", {}).get("banners", []) or []:
                u = b.get("url", "")
                if not u:
                    continue
                info = pipeline.convert(u, "launcher", (960, 960), 82, f"{game}-banner")
                if info:
                    banners.append(
                        {
                            "imageUrl": info["url"],
                            "width": info["w"],
                            "height": info["h"],
                            "jumpUrl": b.get("jump_url", ""),
                        }
                    )
                if len(banners) >= 5:
                    break
        elif kind == "get_announcement":
            for tab in rsp.get("get_announcement_rsp", {}).get("tabs", []) or []:
                name = str(tab.get("tabName") or tab.get("tab_name") or "").strip()
                if not name:
                    continue
                if name not in cat_map:
                    cat_map[name] = {"name": name, "items": []}
                    category_order.append(name)
                for a in tab.get("announcements", []) or []:
                    title = html.unescape(str(a.get("title") or a.get("content") or "")).strip()
                    title = re.sub(r"<[^>]+>", "", title)
                    title = re.sub(r"\s+", " ", title).strip()
                    if not title or len(cat_map[name]["items"]) >= 6:
                        continue
                    ts_raw = a.get("start_ts", a.get("startTs", 0))
                    try:
                        ts = int(ts_raw)
                        secs = ts // 1000 if ts > 1_000_000_000_000 else ts
                        date = dt.datetime.fromtimestamp(secs).strftime("%m/%d")
                    except Exception:
                        date = ""
                    cat_map[name]["items"].append({"title": title, "date": date})
        elif kind == "get_sidebar":
            for item in rsp.get("get_sidebar_rsp", {}).get("sidebars", []) or []:
                media = item.get("media", "")
                dtype = item.get("display_type", item.get("displayType", ""))
                if media and media != "SklandTool" and dtype != "DisplayType_GRID" and media not in sidebar_media:
                    sidebar_media.append(media)
        elif kind == "get_main_bg_image":
            bg = rsp.get("get_main_bg_image_rsp", {}).get("main_bg_image") or {}
            u = str(bg.get("url") or "")
            v = str(bg.get("video_url") or "")
            if u and not u.lower().endswith(".mp4"):
                bg_source = u
            elif v and not v.lower().endswith(".mp4"):
                bg_source = v

    bg_info = pipeline.convert(bg_source, "launcher", (1920, 1920), 80, f"{game}-bg") if bg_source else None
    categories = [cat_map[k] for k in category_order]
    return {
        "backgroundUrl": bg_info["url"] if bg_info else "",
        "banners": banners,
        "categories": categories,
        "sidebars": sidebar_media,
    }


def local_day_key(ts_seconds: float) -> str:
    d = dt.datetime.fromtimestamp(ts_seconds)
    return f"{d.year:04d}-{d.month:02d}-{d.day:02d}"


def parse_attendance(raw: dict[str, Any], pipeline: AssetPipeline) -> dict[str, Any] | None:
    data = raw.get("data") if isinstance(raw.get("data"), dict) else raw
    if not isinstance(data, dict):
        return None
    raw_cal = data.get("calendar")
    raw_map = data.get("resourceInfoMap")
    if not isinstance(raw_cal, list) or not isinstance(raw_map, dict):
        return None

    is_ak = any(isinstance(e, dict) and "resourceId" in e for e in raw_cal)
    calendar = []
    for e in raw_cal:
        if not isinstance(e, dict):
            continue
        if is_ak:
            calendar.append(
                {
                    "awardId": str(e.get("resourceId", "")),
                    "available": bool(e.get("available")),
                    "done": bool(e.get("done")),
                    "count": int(e.get("count") or 0),
                }
            )
        else:
            calendar.append(
                {
                    "awardId": str(e.get("awardId", "")),
                    "available": bool(e.get("available")),
                    "done": bool(e.get("done")),
                    "count": int(e.get("count") or 0),
                }
            )

    resource_map: dict[str, Any] = {}
    for rid, entry in raw_map.items():
        if not isinstance(entry, dict):
            continue
        icon_src = entry.get("icon") or (
            f"https://web.hycdn.cn/arknights/game/assets/item/{rid}.png" if is_ak else ""
        )
        resource_map[str(rid)] = {
            "id": str(rid),
            "count": int(entry.get("count") or 0),
            "name": str(entry.get("name") or ""),
            "icon": pipeline.url(icon_src, "items", 128, 84, f"item-{rid}"),
        }

    if isinstance(data.get("hasToday"), bool):
        has_today = data["hasToday"]
    else:
        claimable = next((i for i, c in enumerate(calendar) if c["available"] and not c["done"]), -1)
        if calendar:
            has_today = claimable < 0
        else:
            cur_ts = float(data.get("currentTs") or 0)
            today_key = local_day_key(cur_ts) if cur_ts > 0 else ""
            has_today = any(
                cur_ts > 0 and local_day_key(float(r.get("ts") or 0)) == today_key
                for r in (data.get("records") or [])
                if isinstance(r, dict)
            )

    total = len(calendar)
    today_index = data.get("todayIndex")
    tomorrow_index = data.get("tomorrowIndex")
    if not isinstance(today_index, int) or today_index < 0 or today_index >= total:
        today_index = next((i for i, c in enumerate(calendar) if c["available"] and not c["done"]), -1)
        if today_index < 0:
            done_indices = [i for i, c in enumerate(calendar) if c["done"]]
            today_index = done_indices[-1] if done_indices else (0 if total else None)
        if isinstance(today_index, int):
            tomorrow_index = today_index + 1 if today_index + 1 < total else None
        else:
            tomorrow_index = None
    elif not isinstance(tomorrow_index, int) or tomorrow_index < 0 or tomorrow_index >= total:
        tomorrow_index = today_index + 1 if today_index + 1 < total else None

    first_raw = data.get("first") if isinstance(data.get("first"), list) else []
    first = [
        {
            "awardId": str(e.get("awardId") or e.get("resourceId") or ""),
            "available": bool(e.get("available")),
            "done": bool(e.get("done")),
            "count": int(e.get("count") or 0),
        }
        for e in first_raw
        if isinstance(e, dict)
    ]

    return {
        "currentTs": str(data.get("currentTs") or ""),
        "calendar": calendar,
        "first": first,
        "resourceInfoMap": resource_map,
        "hasToday": has_today,
        "todayIndex": today_index,
        "tomorrowIndex": tomorrow_index,
    }


def ak_avatar_url(char_id: str) -> str:
    return (
        "https://web.hycdn.cn/arknights/game/assets/char_skin/avatar/"
        + urllib.parse.quote(f"{char_id}#1", safe="")
        + ".png"
    )


def _save_cropped_webp(
    pipeline: "AssetPipeline",
    src_url: str,
    box_frac: tuple[float, float, float, float] | None,
    max_wh: tuple[int, int],
    group: str,
    hint: str,
    quality: int = 82,
) -> dict[str, Any] | None:
    """Crop + compress a public CDN image into a deterministic local webp and register used_paths."""
    key = f"{group}|{max_wh}|crop-{box_frac}|{src_url}"
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]
    filename = f"{slugify(hint)}-{digest}.webp"
    target_dir = pipeline.out_dir / group
    target = target_dir / filename
    public_url = f"{PUBLIC_PREFIX}/{group}/{filename}"
    if target.is_file():
        try:
            with Image.open(target) as existing:
                w, h = existing.size
            pipeline.used_paths.add(target.resolve())
            return {"url": public_url, "w": int(w), "h": int(h)}
        except Exception:
            pass
    raw = pipeline.bytes_for(src_url)
    if not raw:
        return None
    im = Image.open(io.BytesIO(raw))
    im = ImageOps.exif_transpose(im)
    has_alpha = "A" in im.getbands() or (im.mode == "P" and "transparency" in im.info)
    im = im.convert("RGBA" if has_alpha else "RGB")
    if box_frac is not None:
        l, t, r, b = box_frac
        im = im.crop((int(im.width * l), int(im.height * t), int(im.width * r), int(im.height * b)))
    im.thumbnail(max_wh, Image.Resampling.LANCZOS)
    target_dir.mkdir(parents=True, exist_ok=True)
    im.save(target, format="WEBP", quality=quality, method=4)
    pipeline.used_paths.add(target.resolve())
    return {"url": public_url, "w": int(im.width), "h": int(im.height)}


def build_si_showcase_char(pipeline: "AssetPipeline") -> dict[str, Any] | None:
    """Build the bundled Si (祀) showcase entry from public Skland Endfield wiki CDN art.

    Si is a 6-star 辅助 / 寒冷 Endfield operator (`wikiItemId=2338`) not owned by the source
    account, so she is stored separately in `endfield.showcaseChars` (never mixed into the
    real owned list `endfield.chars`). Uses only public wiki image URLs and static public tags;
    reads no credentials and makes no signed API calls.
    """
    # From Skland wiki item 2338 (`document.extraInfo.illustration` and `brief.cover`).
    ill_src = "https://bbs.hycdn.cn/image/common/20261014/4826366/6acf92b09b052e6236f0c2fa_db193eac.png"
    cover_src = "https://bbs.hycdn.cn/image/common/20261014/4826366/6acf92a9b8edfebe3af524e0_56331367.png"

    # Body-focused crop of the 1392x1392 full art so she matches the scale of the other two slots.
    ill = _save_cropped_webp(pipeline, ill_src, (0.26, 0.22, 0.62, 0.81), (640, 860), "illustrations", "char-ill-祀")
    av_sq = _save_cropped_webp(pipeline, cover_src, (0.0, 0.0, 1.0, 456 / 564), (144, 144), "avatars", "char-av-祀")
    av_rt_url = pipeline.url(cover_src, "avatars", 200, 84, "char-rt-祀")
    ill_url = (ill["url"] if ill else "") or av_rt_url
    av_sq_url = (av_sq["url"] if av_sq else "") or av_rt_url
    if not ill_url or not av_sq_url:
        print("[guide-snapshot] [warn] Si showcase assets unavailable; skipped")
        return None

    return {
        "id": "38bc410d7e134743ed8ee881d8400833",
        "wikiItemId": "2338",
        "name": "祀",
        "rarity": 6,
        "rarityKey": "rarity_6",
        "professionKey": "profession_supporter",
        "professionName": "辅助",
        "propertyKey": "char_property_cryst",
        "propertyName": "寒冷",
        "weaponType": "双手剑",
        "avatar": av_sq_url,
        "avatarRt": av_rt_url or av_sq_url,
        "illustration": ill_url,
        "illustrationWidth": ill["w"] if ill else 480,
        "illustrationHeight": ill["h"] if ill else 640,
        "tags": ["增幅", "大量伤害", "寒冷附着"],
        "level": 90,
        "evolvePhase": 4,
        "potentialLevel": 0,
        "skillLevels": [12, 10, 12, 12],
        "maxSkillLevels": [12, 12, 12, 12],
        "weaponName": "",
        "weaponLevel": 90,
        "buildProgress": 100,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-data", type=Path, default=default_app_data_dir())
    parser.add_argument("--offline", action="store_true", help="Do not perform any HTTP requests")
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()

    app_data: Path = args.app_data
    repo: Path = args.repo
    if not app_data.is_dir():
        raise SystemExit(f"App data directory not found: {app_data}")

    out_assets = repo / "public" / "assets" / "guide-snapshot"
    out_assets.mkdir(parents=True, exist_ok=True)

    out_json = repo / "src" / "data" / "guide-snapshot.json"
    out_json.parent.mkdir(parents=True, exist_ok=True)

    pipeline = AssetPipeline(app_data, out_assets, args.offline)
    cfg = load_json(app_data / "app_config.json", {}) or {}
    print(f"[guide-snapshot] reading local caches from {app_data}")

    card_detail = load_json(app_data / "user_debug" / "card_detail.json", {}) or {}
    detail = ((card_detail.get("data") or {}).get("detail")) or {}

    # ---- Collect Skland parent accounts & game roles from non-secret account_token_* entries ----
    parents: list[dict[str, Any]] = []
    roles: list[dict[str, Any]] = []
    seen_role_ids: set[str] = set()

    for key in sorted(cfg.keys()):
        m = re.fullmatch(r"account_token_(\d+)", key)
        if not m:
            continue
        tok = cfg.get(key)
        if not isinstance(tok, dict):
            continue
        parent_uid = str(tok.get("userId") or m.group(1))
        ui = tok.get("user_info") if isinstance(tok.get("user_info"), dict) else {}
        raw_roles = tok.get("roles") if isinstance(tok.get("roles"), list) else []
        sk_avatar = pipeline.url(ui.get("avatar"), "avatars", 192, 84, f"skland-avatar-{len(parents)}")
        sk_nickname = str(ui.get("nickname") or (raw_roles[0].get("nickname") if raw_roles else "") or parent_uid)
        parents.append(
            {
                "userId": parent_uid,
                "nickname": sk_nickname,
                "avatar": sk_avatar,
                "gameRoleCount": len(raw_roles),
            }
        )

        for r in raw_roles:
            if not isinstance(r, dict):
                continue
            rid = str(r.get("roleId") or "")
            if not rid or rid in seen_role_ids:
                continue
            game = "arknights" if r.get("app") == "arknights" else "endfield"
            server_id = str(r.get("serverId") or "1")
            level = int(r.get("level") or 1)
            avatar = ""
            if game == "arknights":
                pinfo = load_json(app_data / "arknights" / f"player_info_{rid}.json", {}) or {}
                st = (pinfo.get("data") or {}).get("status") or {}
                if st.get("level"):
                    level = int(st["level"])
                av = st.get("avatar") or {}
                av_src = av.get("base64") or av.get("url") or ""
                avatar = pipeline.url(av_src, "avatars", 192, 84, f"ak-role-avatar-{len(roles)}")
            elif detail.get("base", {}).get("roleId") == rid:
                level = int(detail["base"].get("level") or level)
                avatar = pipeline.url(detail["base"].get("avatarUrl"), "avatars", 192, 84, f"ef-role-avatar-{len(roles)}")

            roles.append(
                {
                    "id": rid,
                    "avatar": avatar,
                    "nickname": str(r.get("nickname") or rid),
                    "level": level,
                    "server": server_id,
                    "status": "online",
                    "userId": parent_uid,
                    "serverId": server_id,
                    "game": game,
                    "u8Authorized": bool(r.get("u8Authorized")),
                }
            )
            seen_role_ids.add(rid)

    selected_id = str(cfg.get("selected_account_id") or "")
    role_ids = {r["id"] for r in roles}
    if selected_id not in role_ids:
        selected_id = next((r["id"] for r in roles if r["game"] == "endfield"), roles[0]["id"] if roles else "")
    # Put selected role first so every consumer that falls back to [0] is consistent.
    roles.sort(key=lambda r: (0 if r["id"] == selected_id else 1, 0 if r["game"] == "endfield" else 1, r["id"]))
    skland_accounts = [
        p for p in parents if any(r["userId"] == p["userId"] for r in roles)
    ]

    # Unbound role candidates from local binding cache (never includes credentials).
    binding = load_json(app_data / "user_debug" / "player_binding.json", {}) or {}
    binding_roles_by_app: dict[str, list[dict[str, Any]]] = {"endfield": [], "arknights": []}
    for entry in (binding.get("data") or {}).get("list", []) or []:
        if not isinstance(entry, dict):
            continue
        app = "arknights" if entry.get("appCode") == "arknights" else "endfield"
        for b in entry.get("bindingList") or []:
            if not isinstance(b, dict) or not b.get("uid"):
                continue
            binding_roles_by_app[app].append(
                {
                    "roleId": str(b.get("uid")),
                    "nickname": str(b.get("nickName") or b.get("nickname") or ""),
                    "level": int(b.get("level") or 1),
                    "serverId": str(b.get("channelMasterId") or "1"),
                    "game": app,
                    "avatarUrl": "",
                    "u8Authorized": False,
                }
            )

    # ---- Endfield detail ----
    ef_base_raw = detail.get("base") or {}
    ef_base = {
        "name": str(ef_base_raw.get("name") or ""),
        "level": int(ef_base_raw.get("level") or 60),
        "worldLevel": ef_base_raw.get("worldLevel"),
        "charNum": ef_base_raw.get("charNum"),
        "weaponNum": ef_base_raw.get("weaponNum"),
        "docNum": ef_base_raw.get("docNum"),
        "roleId": str(ef_base_raw.get("roleId") or selected_id),
        "createTime": str(ef_base_raw.get("createTime") or ""),
        "avatarUrl": pipeline.url(ef_base_raw.get("avatarUrl"), "avatars", 192, 84, "ef-base-avatar"),
        "mainMission": {"description": str((ef_base_raw.get("mainMission") or {}).get("description") or "")},
    }
    dungeon = detail.get("dungeon") or {}
    daily = detail.get("dailyMission") or {}
    weekly = detail.get("weeklyMission") or {}
    bp = detail.get("bpSystem") or {}
    ef_progress = {
        "curStamina": int(dungeon.get("curStamina") or 0),
        "maxStamina": int(dungeon.get("maxStamina") or 360),
        "dailyActivation": int(daily.get("dailyActivation") or 0),
        "maxDailyActivation": int(daily.get("maxDailyActivation") or 100),
        "weeklyScore": int(weekly.get("score") or 0),
        "weeklyTotal": int(weekly.get("total") or 10),
        "bpCurLevel": int(bp.get("curLevel") or 0),
        "bpMaxLevel": int(bp.get("maxLevel") or 60),
    }

    ef_chars: list[dict[str, Any]] = []
    owned_for_ship: list[dict[str, Any]] = []
    for ch in detail.get("chars") or []:
        if not isinstance(ch, dict) or not isinstance(ch.get("charData"), dict):
            continue
        cd = ch["charData"]
        rarity_val = str((cd.get("rarity") or {}).get("value") or "6")
        av_sq = pipeline.url(cd.get("avatarSqUrl"), "avatars", 160, 84, f"char-av-{cd.get('name', '')}")
        av_rt = pipeline.url(cd.get("avatarRtUrl") or cd.get("avatarSqUrl"), "avatars", 200, 84, f"char-rt-{cd.get('name', '')}")
        ill = pipeline.convert(
            cd.get("illustrationUrl") or cd.get("avatarRtUrl") or cd.get("avatarSqUrl"),
            "illustrations",
            (640, 860),
            80,
            f"char-ill-{cd.get('name', '')}",
        )
        user_skills = ch.get("userSkills") or {}
        skill_entries = list(user_skills.values()) if isinstance(user_skills, dict) else []
        skill_levels = [int(s.get("level") or 1) for s in skill_entries if isinstance(s, dict)][:4]
        max_skill_levels = [int(s.get("maxLevel") or 12) for s in skill_entries if isinstance(s, dict)][:4]
        weapon = ch.get("weapon") or {}
        weapon_data = weapon.get("weaponData") if isinstance(weapon.get("weaponData"), dict) else {}
        weapon_name = str(weapon_data.get("name") or weapon.get("name") or "")
        weapon_level = int(weapon.get("level") or 0)
        level = int(ch.get("level") or 1)
        max_phase_level = 90 if int(rarity_val) >= 6 else (80 if int(rarity_val) == 5 else 70)
        skill_ratio = (
            sum(l / max(m, 1) for l, m in zip(skill_levels, max_skill_levels)) / len(skill_levels)
            if skill_levels
            else 0
        )
        build_progress = round(
            min(100, (level / max_phase_level) * 50 + (int(ch.get("evolvePhase") or 0) / 4) * 20 + skill_ratio * 30)
        )
        char_entry = {
            "id": str(cd.get("id") or ch.get("id") or ""),
            "wikiItemId": str(ch.get("wikiItemId") or ""),
            "name": str(cd.get("name") or ""),
            "rarity": int(rarity_val),
            "rarityKey": str((cd.get("rarity") or {}).get("key") or f"rarity_{rarity_val}"),
            "professionKey": str((cd.get("profession") or {}).get("key") or "profession_guard"),
            "professionName": str((cd.get("profession") or {}).get("value") or ""),
            "propertyKey": str((cd.get("property") or {}).get("key") or "char_property_physical"),
            "propertyName": str((cd.get("property") or {}).get("value") or ""),
            "weaponType": str((cd.get("weaponType") or {}).get("value") or ""),
            "avatar": av_sq or av_rt,
            "avatarRt": av_rt or av_sq,
            "illustration": (ill["url"] if ill else "") or av_rt or av_sq,
            "illustrationWidth": ill["w"] if ill else 480,
            "illustrationHeight": ill["h"] if ill else 640,
            "tags": [str(t) for t in (cd.get("tags") or [])[:4]],
            "level": level,
            "evolvePhase": int(ch.get("evolvePhase") or 0),
            "potentialLevel": int(ch.get("potentialLevel") or 0),
            "skillLevels": skill_levels,
            "maxSkillLevels": max_skill_levels,
            "weaponName": weapon_name,
            "weaponLevel": weapon_level,
            "buildProgress": build_progress,
        }
        ef_chars.append(char_entry)

        talent = ch.get("talent") or {}
        ids: list[str] = []
        for tkey in ("abilityTalents", "combatTalents", "cultivationTalents"):
            for t in cd.get(tkey) or []:
                if isinstance(t, dict) and t.get("id"):
                    ids.append(str(t["id"]))
        for tkey in ("latestSpaceshipSkillNodes", "latestFactorySkillNodes"):
            for tid in talent.get(tkey) or []:
                ids.append(str(tid))
        owned_for_ship.append(
            {
                "ids": ids,
                "name": char_entry["name"],
                "avatar": av_sq or av_rt,
                "basenames": {
                    pipeline.url_basename(str(cd.get(k) or ""))
                    for k in ("avatarSqUrl", "avatarRtUrl", "illustrationUrl")
                },
            }
        )

    # Sort characters exactly like CharactersPage (rarity desc -> level desc -> zh name).
    ef_chars.sort(key=lambda c: (-c["rarity"], -c["level"], c["name"]))

    def medal_display_icon(m: dict[str, Any]) -> str:
        ad = m.get("achievementData") or {}
        lv = min(int(ad.get("initLevel") or 1) + int(m.get("level") or 1) - 1, 3)
        if m.get("isPlated") and ad.get("platedIcon"):
            return str(ad["platedIcon"])
        if lv >= 3 and ad.get("reforge3Icon"):
            return str(ad["reforge3Icon"])
        if lv >= 2 and ad.get("reforge2Icon"):
            return str(ad["reforge2Icon"])
        return str(ad.get("initIcon") or "")

    medals: list[dict[str, Any]] = []
    medal_by_id: dict[str, dict[str, Any]] = {}
    for m in detail.get("achieve", {}).get("achieveMedals", []) or []:
        if not isinstance(m, dict) or not isinstance(m.get("achievementData"), dict):
            continue
        ad = m["achievementData"]
        local_icon = pipeline.url(medal_display_icon(m), "medals", 160, 84, f"medal-{ad.get('id', '')[:8]}")
        if not local_icon:
            continue
        entry = {
            "achievementData": {
                "id": str(ad.get("id") or ""),
                "name": str(ad.get("name") or ""),
                "initIcon": local_icon,
                "reforge2Icon": "",
                "reforge3Icon": "",
                "platedIcon": "",
                "cateName": str(ad.get("cateName") or ""),
                "canCertify": bool(ad.get("canCertify")),
                "cate": str(ad.get("cate") or ""),
                "initLevel": int(ad.get("initLevel") or 1),
            },
            "level": int(m.get("level") or 1),
            "isPlated": bool(m.get("isPlated")),
            "obtainTs": str(m.get("obtainTs") or ""),
        }
        medals.append(entry)
        medal_by_id[entry["achievementData"]["id"]] = entry

    display_map = detail.get("achieve", {}).get("display") or {}
    display_ids = []
    if isinstance(display_map, dict):
        def slot_key(k: Any) -> tuple[int, str]:
            s = str(k)
            return (int(s) if s.isdigit() else 999, s)
        display_ids = [str(display_map[k]) for k in sorted(display_map.keys(), key=slot_key)]
    display_medals = [medal_by_id[mid] for mid in display_ids if mid in medal_by_id][:10]
    if not display_medals:
        display_medals = medals[:10]

    domains: list[dict[str, Any]] = []
    for d in detail.get("domain") or []:
        if not isinstance(d, dict):
            continue
        settlements = []
        for s in d.get("settlements") or []:
            if not isinstance(s, dict):
                continue
            settlements.append(
                {
                    "id": str(s.get("id") or ""),
                    "level": int(s.get("level") or 0),
                    "exp": str(s.get("exp") or "0"),
                    "expToLevelUp": str(s.get("expToLevelUp") or "0"),
                    "remainMoney": str(s.get("remainMoney") or "0"),
                    "moneyMax": str(s.get("moneyMax") or "0"),
                    "name": str(s.get("name") or ""),
                    "lastTickTime": str(s.get("lastTickTime") or ""),
                    "isFinalMaxLevel": bool(s.get("isFinalMaxLevel")),
                    "officerCharAvatar": pipeline.url(
                        s.get("officerCharAvatar"), "avatars", 120, 84, f"officer-{s.get('id', '')}"
                    ),
                }
            )
        mm = d.get("moneyMgr") or {}
        domains.append(
            {
                "domainId": str(d.get("domainId") or ""),
                "name": str(d.get("name") or ""),
                "level": int(d.get("level") or 0),
                "moneyMgr": {"count": str(mm.get("count") or "0"), "total": str(mm.get("total") or "0")},
                "settlements": settlements,
            }
        )

    ship_rooms_raw = ((detail.get("spaceShip") or {}).get("rooms")) or []
    ship_rooms: list[dict[str, Any]] = []
    for room in ship_rooms_raw:
        if not isinstance(room, dict):
            continue
        rtype = room.get("type")
        if rtype not in (0, 1, 2, 5):
            continue
        chars_out = []
        for sc in room.get("chars") or []:
            if not isinstance(sc, dict):
                continue
            ship_cid = str(sc.get("charId") or "")
            matched = next((o for o in owned_for_ship if any(ship_cid in tid for tid in o["ids"])), None)
            if matched is None and sc.get("avatarUrl"):
                base_name = pipeline.url_basename(str(sc["avatarUrl"]))
                matched = next((o for o in owned_for_ship if base_name in o["basenames"]), None)
            avatar_local = (
                matched["avatar"]
                if matched and matched.get("avatar")
                else pipeline.url(sc.get("avatarUrl"), "avatars", 128, 84, f"ship-{ship_cid}")
            )
            chars_out.append(
                {
                    "charId": ship_cid,
                    "name": (matched["name"] if matched else "") or ship_cid,
                    "avatar": avatar_local,
                    "physicalStrength": round(float(sc.get("physicalStrength") or 0)),
                    "favorability": int(sc.get("favorability") or 0),
                }
            )
        ship_rooms.append({"type": int(rtype), "level": int(room.get("level") or 1), "chars": chars_out})
    # Control center first, matching sortSpaceshipRooms.
    ship_rooms.sort(key=lambda r: 0 if r["type"] == 0 else 1)

    # ---- Arknights player_info snapshots ----
    ak_by_role: dict[str, Any] = {}
    for r in roles:
        if r["game"] != "arknights":
            continue
        uid = r["id"]
        raw_info = load_json(app_data / "arknights" / f"player_info_{uid}.json", {}) or {}
        data = raw_info.get("data") or {}
        if not data:
            continue
        bld_raw = data.get("building") or {}
        referenced_char_ids: set[str] = set()
        for key in ("control", "powers", "tradings", "manufactures", "dormitories", "meeting"):
            for seg in bld_raw.get(key) or []:
                if isinstance(seg, dict):
                    for ch in seg.get("chars") or []:
                        if isinstance(ch, dict) and ch.get("charId"):
                            referenced_char_ids.add(str(ch["charId"]))
        for ch in bld_raw.get("tiredChars") or []:
            if isinstance(ch, dict) and ch.get("charId"):
                referenced_char_ids.add(str(ch["charId"]))
        tr = bld_raw.get("training") or {}
        for sub in (tr.get("trainee"), tr.get("trainer")):
            if isinstance(sub, dict) and sub.get("charId"):
                referenced_char_ids.add(str(sub["charId"]))
        sec = (data.get("status") or {}).get("secretary") or {}
        if sec.get("charId"):
            referenced_char_ids.add(str(sec["charId"]))

        raw_char_map = data.get("charInfoMap") or {}
        char_info_map = {}
        avatars_map = {}
        for cid in sorted(referenced_char_ids):
            meta = raw_char_map.get(cid) or {}
            char_info_map[cid] = {
                "id": cid,
                "name": str(meta.get("name") or cid),
                "rarity": int(meta.get("rarity") or 0),
                "profession": str(meta.get("profession") or ""),
            }
            avatars_map[cid] = pipeline.url(ak_avatar_url(cid), "ak-avatars", 120, 84, f"akav-{cid}")

        # Filter activities with stages and keep newest 4 per chapter group (bounded asset count).
        acts = data.get("activity") or []
        act_meta_map = data.get("activityInfoMap") or {}
        buckets: dict[str, list[dict[str, Any]]] = {"sidestory": [], "ministory": [], "branchline": [], "other": []}
        for a in acts:
            zones = a.get("zones") or []
            total = sum(int(z.get("totalStage") or 0) for z in zones if isinstance(z, dict))
            if total <= 0:
                continue
            meta = act_meta_map.get(a.get("actId")) or {}
            t = str(meta.get("type") or "").upper()
            grp = "sidestory" if t == "SIDESTORY" else "ministory" if t == "MINISTORY" else "branchline" if t == "BRANCHLINE" else "other"
            buckets[grp].append(a)
        kept_acts = []
        kept_act_ids: set[str] = set()
        for grp, lst in buckets.items():
            lst.sort(
                key=lambda a: int((act_meta_map.get(a.get("actId")) or {}).get("startTime") or 0),
                reverse=True,
            )
            for a in lst[:4]:
                aid = str(a.get("actId"))
                kept_acts.append(
                    {
                        "actId": aid,
                        "actReplicaId": a.get("actReplicaId") or "",
                        "zones": [
                            {
                                "clearedStage": int(z.get("clearedStage") or 0),
                                "totalStage": int(z.get("totalStage") or 0),
                            }
                            for z in (a.get("zones") or [])
                            if isinstance(z, dict)
                        ],
                    }
                )
                kept_act_ids.add(aid)

        def cover_url(u: str | None, hint: str) -> str:
            return pipeline.url(u, "covers", 960, 78, hint) if u else ""

        activity_info_map = {}
        for aid in sorted(kept_act_ids):
            meta = act_meta_map.get(aid) or {}
            activity_info_map[aid] = {
                "id": aid,
                "name": str(meta.get("name") or aid),
                "type": str(meta.get("type") or ""),
                "startTime": int(meta.get("startTime") or 0),
                "picUrl": cover_url(meta.get("picUrl"), f"act-{aid}"),
            }

        campaign = data.get("campaign") or {}
        camp_records = [
            {"campaignId": str(x.get("campaignId")), "maxKills": int(x.get("maxKills") or 0)}
            for x in (campaign.get("records") or [])
            if isinstance(x, dict) and x.get("campaignId")
        ]
        camp_meta_raw = data.get("campaignInfoMap") or {}
        zone_meta_raw = data.get("campaignZoneInfoMap") or {}
        camp_info_map = {}
        used_zones: set[str] = set()
        for x in camp_records:
            cid = x["campaignId"]
            meta = camp_meta_raw.get(cid) or {}
            zid = str(meta.get("campaignZoneId") or "")
            if zid:
                used_zones.add(zid)
            camp_info_map[cid] = {
                "name": str(meta.get("name") or cid),
                "picUrl": cover_url(meta.get("picUrl"), f"camp-{cid}"),
                "campaignZoneId": zid,
            }
        camp_zone_map = {
            zid: {"name": str((zone_meta_raw.get(zid) or {}).get("name") or "")}
            for zid in sorted(used_zones)
        }

        rogue = data.get("rogue") or {}
        rogue_records = clean_tree(rogue.get("records") or [])
        rogue_meta_raw = data.get("rogueInfoMap") or {}
        rogue_info_map = {}
        for rec in rogue_records:
            rid = str(rec.get("rogueId") or "")
            meta = rogue_meta_raw.get(rid) or {}
            rogue_info_map[rid] = {
                "name": str(meta.get("name") or rid),
                "sort": int(meta.get("sort") or 0),
                "picUrl": cover_url(meta.get("picUrl"), f"rogue-{rid}"),
            }

        tower = data.get("tower") or {}
        tower_records = clean_tree(tower.get("records") or [])
        tower_meta_raw = data.get("towerInfoMap") or {}
        tower_info_map = {}
        for rec in tower_records:
            tid = str(rec.get("towerId") or "")
            meta = tower_meta_raw.get(tid) or {}
            tower_info_map[tid] = {
                "name": str(meta.get("name") or tid),
                "subName": str(meta.get("subName") or ""),
                "picUrl": cover_url(meta.get("picUrl"), f"tower-{tid}"),
            }

        boss_rush = []
        for b in data.get("bossRush") or []:
            if isinstance(b, dict) and b.get("id"):
                boss_rush.append(
                    {
                        "id": str(b["id"]),
                        "picUrl": cover_url(b.get("picUrl"), f"bossrush-{b['id']}"),
                        "record": clean_tree(b.get("record") or {}),
                    }
                )

        st = data.get("status") or {}
        ap = st.get("ap") or {}
        av_local = r["avatar"]
        ak_by_role[uid] = {
            "roleId": uid,
            "currentTs": int(data.get("currentTs") or st.get("storeTs") or int(time.time())),
            "status": {
                "name": str(st.get("name") or r["nickname"]),
                "uid": uid,
                "level": int(st.get("level") or r["level"]),
                "ap": {
                    "current": int(ap.get("current") or 0),
                    "max": int(ap.get("max") or 0),
                },
                "charCnt": int(st.get("charCnt") or 0),
                "skinCnt": int(st.get("skinCnt") or 0),
                "mainStageProgress": str(st.get("mainStageProgress") or ""),
                "secretary": clean_tree(sec),
            },
            "avatarUrl": av_local,
            "recruit": clean_tree(data.get("recruit") or []),
            "building": clean_tree(bld_raw),
            "charInfoMap": char_info_map,
            "avatars": avatars_map,
            "stageInfoMap": clean_tree(data.get("stageInfoMap") or {}),
            "activity": kept_acts,
            "activityInfoMap": activity_info_map,
            "campaign": {"records": camp_records},
            "campaignInfoMap": camp_info_map,
            "campaignZoneInfoMap": camp_zone_map,
            "rogue": {"records": rogue_records},
            "rogueInfoMap": rogue_info_map,
            "tower": {"records": tower_records},
            "towerInfoMap": tower_info_map,
            "sandbox": clean_tree(data.get("sandbox") or []),
            "bossRush": boss_rush,
        }

    ak_roles_with_info = [r["id"] for r in roles if r["id"] in ak_by_role]
    preferred_ak_recruit = next(
        (
            rid
            for rid in ak_roles_with_info
            if any(recruit_slot_state_local(s, ak_by_role[rid]["currentTs"]) == "running" for s in ak_by_role[rid]["recruit"])
        ),
        ak_roles_with_info[0] if ak_roles_with_info else "",
    )
    preferred_ak_gamedata = next(
        (
            rid
            for rid in ak_roles_with_info
            if ak_by_role[rid]["status"].get("mainStageProgress")
            and int(ak_by_role[rid]["status"].get("level") or 0) >= 50
        ),
        next(
            (rid for rid in ak_roles_with_info if ak_by_role[rid]["status"].get("mainStageProgress")),
            preferred_ak_recruit,
        ),
    )

    # ---- Attendance ----
    attendance_by_role: dict[str, Any] = {}
    for r in roles:
        raw_att = load_json(app_data / "arknights" / f"raw_attendance_{r['id']}.json", None)
        if raw_att:
            parsed = parse_attendance(raw_att, pipeline)
            if parsed and parsed["calendar"]:
                attendance_by_role[r["id"]] = parsed
    att_role_ids = [r["id"] for r in roles if r["id"] in attendance_by_role]
    att_default_role = att_role_ids[0] if att_role_ids else ""
    auto_sign_ids = [str(x) for x in (cfg.get("card_auto_sign_users") or [])]

    # ---- Gacha records ----
    ef_role_by_parent = {
        r["userId"]: r["id"] for r in roles if r["game"] == "endfield"
    }
    gacha_by_role: dict[str, Any] = {}

    def compact_record(rec: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {
            "kind": rec.get("kind") or "draw",
            "poolId": str(rec.get("poolId") or ""),
            "poolName": str(rec.get("poolName") or ""),
            "nameText": str(rec.get("nameText") or rec.get("charName") or rec.get("weaponName") or ""),
            "gachaTs": str(rec.get("gachaTs") or "0"),
            "seqId": str(rec.get("seqId") or ""),
        }
        for k in ("charId", "charName", "weaponId", "weaponName", "weaponType", "rarity", "isFree", "isNew", "pos"):
            if k in rec and rec[k] is not None:
                out[k] = rec[k]
        return out

    for fn in sorted((app_data / "gacha_records").glob("*.json")):
        if fn.name == "total.json":
            continue
        data = load_json(fn, {}) or {}
        recs = data.get("records") or []
        if not recs:
            continue
        name = fn.name
        role_id = ""
        if name.startswith("arknights_gacha_records_"):
            uid = name[len("arknights_gacha_records_") : -len(".json")]
            role_id = uid if uid in role_ids and next(r for r in roles if r["id"] == uid)["game"] == "arknights" else ""
        elif name.startswith("gacha_records_"):
            parts = name[: -len(".json")].split("_")
            if len(parts) == 4:
                parent_uid = parts[2]
                role_id = ef_role_by_parent.get(parent_uid, "")
        elif name.startswith("gacha_weapon_records_"):
            parts = name[: -len(".json")].split("_")
            if len(parts) == 5:
                parent_uid = parts[3]
                target_role = ef_role_by_parent.get(parent_uid, "")
                if target_role:
                    entry = gacha_by_role.setdefault(
                        target_role,
                        {
                            "roleId": target_role,
                            "game": "endfield",
                            "lastSyncTime": data.get("lastSyncTime") or 0,
                            "pools": clean_tree(data.get("pools") or {}),
                            "records": [],
                            "weaponPools": {},
                            "weaponRecords": [],
                        },
                    )
                    entry["weaponPools"] = clean_tree(data.get("pools") or {})
                    entry["weaponRecords"] = [compact_record(r) for r in recs if isinstance(r, dict)]
            continue
        if not role_id:
            continue
        is_ak = name.startswith("arknights_")
        entry = gacha_by_role.setdefault(
            role_id,
            {
                "roleId": role_id,
                "game": "arknights" if is_ak else "endfield",
                "lastSyncTime": data.get("lastSyncTime") or 0,
                "pools": {},
                "records": [],
                "weaponPools": {},
                "weaponRecords": [],
            },
        )
        entry["pools"] = clean_tree(data.get("pools") or {})
        entry["records"] = [compact_record(r) for r in recs if isinstance(r, dict)]
        entry["lastSyncTime"] = data.get("lastSyncTime") or entry["lastSyncTime"]

    # Avatar map for six-star items (so local pity overview can show operator icons offline).
    raw_av_map = load_json(app_data / "gacha_avatar_map.json", {}) or {}
    six_star_ids: set[str] = set()
    for entry in gacha_by_role.values():
        for r in entry["records"]:
            if r.get("rarity") == 6 and r.get("charId"):
                six_star_ids.add(str(r["charId"]))
    six_star_avatars = {}
    for cid in sorted(six_star_ids):
        u = pipeline.url(raw_av_map.get(cid), "avatars", 128, 84, f"six-{cid}")
        if u:
            six_star_avatars[cid] = u

    gacha_role_ids = [r["id"] for r in roles if r["id"] in gacha_by_role]
    gacha_default_role = selected_id if selected_id in gacha_by_role else (gacha_role_ids[0] if gacha_role_ids else "")

    # ---- To-Do (real user lists, normalized) ----
    todo_lists: list[dict[str, Any]] = []
    for l in cfg.get("todo_lists") or []:
        if not isinstance(l, dict):
            continue
        items = []
        for idx, it in enumerate(l.get("items") or []):
            if not isinstance(it, dict):
                continue
            item: dict[str, Any] = {
                "id": str(it.get("id") or f"todo-{idx}"),
                "content": str(it.get("content") or ""),
                "done": bool(it.get("done")),
                "priority": int(it.get("priority") or 0),
                "tags": [str(t) for t in (it.get("tags") or [])],
                "subtasks": clean_tree(it.get("subtasks") or []),
                "createdAt": int(it.get("createdAt") or 0),
                "order": int(it.get("order") if it.get("order") is not None else idx),
            }
            if it.get("due") is not None:
                item["due"] = int(it["due"])
            if it.get("note"):
                item["note"] = str(it["note"])
            items.append(item)
        todo_lists.append(
            {
                "id": str(l.get("id") or "guide-list-1"),
                "title": str(l.get("title") or ""),
                **({"description": str(l["description"])} if l.get("description") else {}),
                "color": str(l.get("color") or "#6366f1"),
                "icon": str(l.get("icon") or "file"),
                **({"group": str(l["group"])} if l.get("group") else {}),
                "dailyResetEnabled": bool(l.get("dailyResetEnabled")),
                "dailyResetTime": str(l.get("dailyResetTime") or "04:00"),
                "items": items,
                "sortMode": str(l.get("sortMode") or "manual"),
                "hideCompleted": bool(l.get("hideCompleted")),
                "createdAt": int(l.get("createdAt") or 0),
                "updatedAt": int(l.get("updatedAt") or 0),
            }
        )

    # ---- Dashboard tabs (for sidebar list consistency) ----
    raw_tabs = cfg.get("dashboard_tabs") or []
    dash_tabs: list[dict[str, Any]] = []
    for t in raw_tabs[:3]:
        if not isinstance(t, dict) or not t.get("id"):
            continue
        dash_tabs.append(
            {
                "id": str(t["id"]),
                "name": str(t.get("name") or ""),
                "icon": str(t.get("icon") or "home"),
                "tags": [str(x) for x in (t.get("tags") or [])],
                "cards": [],
                "defaultRoleId": str(t.get("defaultRoleId") or selected_id),
                "createdAt": int(t.get("createdAt") or 0),
                "updatedAt": int(t.get("updatedAt") or 0),
            }
        )
    if not dash_tabs:
        dash_tabs.append(
            {
                "id": "guide-tab-overview",
                "name": "综合概览",
                "icon": "chart",
                "tags": [],
                "cards": [],
                "defaultRoleId": selected_id,
                "createdAt": 0,
                "updatedAt": 0,
            }
        )
    dash_active_tab = str(cfg.get("dashboard_active_tab") or dash_tabs[0]["id"])
    if dash_active_tab not in {t["id"] for t in dash_tabs}:
        dash_active_tab = dash_tabs[0]["id"]

    # ---- Preferences ----
    theme_color_id = str(cfg.get("theme_color") or "indigo")
    theme_color_label = theme_color_id
    for custom in cfg.get("theme_custom_colors") or []:
        if isinstance(custom, dict) and custom.get("name") == theme_color_id:
            theme_color_label = str(custom.get("label") or theme_color_id)
            break

    preferences = {
        "themeMode": str(cfg.get("theme_mode") or "system"),
        "themeColor": theme_color_id,
        "themeColorLabel": theme_color_label,
        "closeAction": str(cfg.get("close_action") or "ask"),
        "refreshOnSwitch": bool(cfg.get("refresh_on_account_switch")),
        "lazyLoadEnabled": cfg.get("lazy_load_enabled", True) is not False,
        "wikiDetailPreload": bool(cfg.get("wiki_detail_preload")),
        "glassClarity": int(cfg.get("glass_clarity") or 60),
        "updateChannel": str(cfg.get("update_channel") or "stable"),
    }

    # ---- Account page grouped roles ----
    account_groups = []
    for p in skland_accounts:
        bound_roles = [r for r in roles if r["userId"] == p["userId"]]
        unbound: list[dict[str, Any]] = []
        account_groups.append(
            {
                "userId": p["userId"],
                "nickname": p["nickname"],
                "avatar": p["avatar"],
                "roles": [
                    {
                        "roleId": r["id"],
                        "nickname": r["nickname"],
                        "level": r["level"],
                        "serverId": r["serverId"],
                        "game": r["game"],
                        "avatarUrl": r["avatar"],
                        "u8Authorized": r["u8Authorized"],
                    }
                    for r in bound_roles
                ],
                "unboundRoles": unbound,
            }
        )

    # ---- Launcher (public official API + bundled local images) ----
    print("[guide-snapshot] fetching public official launcher banners/notices/backgrounds...")
    ef_launcher_raw = fetch_launcher_bundle("6LL0KJuqHBVz33WK") if not args.offline else {}
    ak_launcher_raw = fetch_launcher_bundle("GzD1CpaWgmSq1wew") if not args.offline else {}
    launcher_ef = parse_launcher_bundle(ef_launcher_raw, pipeline, "endfield", args.offline)
    launcher_ak = parse_launcher_bundle(ak_launcher_raw, pipeline, "arknights", args.offline)
    if not launcher_ef["backgroundUrl"]:
        # Local fallback background already cached for the app if public fetch was unavailable.
        bg_local = app_data / "backgrounds" / "bg.webp"
        if bg_local.is_file():
            info = pipeline.convert(str(bg_local), "launcher", (1920, 1920), 80, "fallback-bg")
            launcher_ef["backgroundUrl"] = info["url"] if info else ""

    playtime_ef = int(cfg.get("game_playtime_total_seconds") or 0)
    playtime_ak = int(cfg.get("game_playtime_total_seconds_arknights") or 0)
    launcher_ef["playtimeSeconds"] = max(playtime_ef, 3600)
    launcher_ak["playtimeSeconds"] = max(playtime_ak, 3600)

    snapshot = {
        "meta": {
            "version": 1,
            "capturedAt": dt.datetime.now().isoformat(timespec="seconds"),
            "capturedAtMs": int(time.time() * 1000),
        },
        "preferences": preferences,
        "selectedAccountId": selected_id,
        "accounts": roles,
        "sklandAccounts": skland_accounts,
        "accountGroups": account_groups,
        "dashboard": {"tabs": dash_tabs, "activeTabId": dash_active_tab},
        "endfield": {
            "base": ef_base,
            "progress": ef_progress,
            "chars": ef_chars,
            "showcaseChars": [],
            "medals": medals,
            "displayMedals": display_medals,
            "domains": domains,
            "spaceShipRooms": ship_rooms,
        },
        "arknights": {
            "byRoleId": ak_by_role,
            "recruitmentRoleId": preferred_ak_recruit,
            "buildingRoleId": preferred_ak_recruit,
            "gameDataRoleId": preferred_ak_gamedata,
        },
        "attendance": {
            "byRoleId": attendance_by_role,
            "roleIds": att_role_ids,
            "defaultRoleId": att_default_role,
            "autoSignRoleIds": auto_sign_ids,
        },
        "gacha": {
            "byRoleId": gacha_by_role,
            "roleIds": gacha_role_ids,
            "defaultRoleId": gacha_default_role,
            "sixStarAvatars": six_star_avatars,
        },
        "todo": {"lists": todo_lists, "templateIds": ["daily", "weekly", "event"]},
        "launcher": {"endfield": launcher_ef, "arknights": launcher_ak},
    }

    # ---- Pseudonymize player nicknames / IDs, then run safety & integrity checks BEFORE writing ----
    operator_avatars: dict[str, str] = {}
    for op_name, cid in OPERATOR_ALIAS_CHAR_IDS.items():
        if op_name in NICKNAME_ALIAS_POOL:
            op_avatar_url = pipeline.url(ak_avatar_url(cid), "ak-avatars", 120, 84, f"akav-{cid}")
            if op_avatar_url:
                operator_avatars[op_name] = op_avatar_url

    snapshot, forbidden_literals, forbidden_numbers, renamed_paths = desensitize_personal_data(
        snapshot, out_assets, rename_files=True, operator_avatars=operator_avatars
    )
    if renamed_paths:
        pipeline.used_paths = {renamed_paths.get(p.resolve(), p) for p in pipeline.used_paths}
    si_showcase_char = build_si_showcase_char(pipeline)
    if si_showcase_char:
        snapshot["endfield"]["showcaseChars"] = [si_showcase_char]
    verify_sanitized(snapshot, out_assets, forbidden_literals, forbidden_numbers)
    serialized = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
    if "hycdn.cn" in serialized or "launcher.hypergryph.com" in serialized:
        # Remote page links (`jumpUrl`) are allowed, remote image hosts are not.
        image_host_check = re.sub(r'"jumpUrl":"[^"]*"', '"jumpUrl":""', serialized)
        if "hycdn.cn" in image_host_check:
            raise RuntimeError("Remote hycdn image URL found in snapshot; localize it first")

    # Remove orphaned files from earlier runs that are no longer referenced.
    for path in out_assets.rglob("*.webp"):
        if path.resolve() not in pipeline.used_paths:
            path.unlink(missing_ok=True)

    out_json.write_text(serialized + "\n", encoding="utf-8")

    asset_total_bytes = sum(p.stat().st_size for p in out_assets.rglob("*") if p.is_file())
    asset_files = sum(1 for p in out_assets.rglob("*") if p.is_file())
    print(
        f"[guide-snapshot] done: accounts={len(roles)} efChars={len(ef_chars)} medals={len(medals)} "
        f"akRoles={len(ak_by_role)} gachaRoles={len(gacha_by_role)}"
    )
    print(
        f"[guide-snapshot] assets={asset_files} files ({asset_total_bytes / 1024:.0f} KiB), "
        f"json={len(serialized.encode('utf-8')) / 1024:.0f} KiB, "
        f"httpDownloads={pipeline.http_count}, localHits={pipeline.local_count}, failedImages={pipeline.fail_count}"
    )


def recruit_slot_state_local(slot: dict[str, Any], current_ts: int) -> str:
    state = int(slot.get("state") or 0)
    finish_ts = int(slot.get("finishTs") or 0)
    now_ms = current_ts * 1000
    if state == 2 and finish_ts > 0:
        return "finished" if finish_ts * 1000 <= now_ms else "running"
    if state == 1:
        return "free"
    if state == 0:
        return "locked"
    return "running" if state == 2 else "free"


def verify_sanitized(
    snapshot: dict[str, Any],
    out_assets: Path,
    forbidden_literals: set[str] | None = None,
    forbidden_numbers: set[str] | None = None,
) -> None:
    missing_assets: list[str] = []

    def walk(node: Any, path: str = "$") -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                ks = str(k)
                if is_forbidden_key(ks):
                    raise RuntimeError(f"Forbidden key detected in snapshot at {path}.{ks}")
                walk(v, f"{path}.{ks}")
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, f"{path}[{i}]")
        elif isinstance(node, str):
            if "appdata" in node.lower() or "image_cache" in node.lower() or "secrets.enc" in node.lower():
                raise RuntimeError(f"Local filesystem path leaked at {path}: {node[:80]}")
            if PHONE_RE.search(node):
                raise RuntimeError(f"Phone-like number detected at {path}: {node}")
            if node.startswith(PUBLIC_PREFIX):
                rel = node[len(PUBLIC_PREFIX) :].lstrip("/")
                target = out_assets / rel
                if not target.is_file():
                    missing_assets.append(node)

    walk(snapshot)
    if missing_assets:
        raise RuntimeError(f"Referenced bundled images missing on disk: {missing_assets[:5]}")

    # Hard gate against raw player handle / ID leaks in either JSON strings or asset filenames.
    serialized = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
    lower_serialized = serialized.lower()
    for lit in sorted(forbidden_literals or set()):
        if lit and lit.lower() in lower_serialized:
            raise RuntimeError(f"Raw player handle leaked in snapshot JSON: {lit!r}")
    for num in sorted(forbidden_numbers or set()):
        if not num:
            continue
        if re.search(rf"(?<!\d){re.escape(num)}(?!\d)", serialized):
            raise RuntimeError(f"Raw numeric ID leaked in snapshot JSON: {num}")
    for file_path in out_assets.rglob("*.webp"):
        fname = file_path.name
        for num in sorted(forbidden_numbers or set()):
            if num and re.search(rf"(?<!\d){re.escape(num)}(?!\d)", fname):
                raise RuntimeError(f"Raw numeric ID leaked in asset filename: {fname}")
        for lit in sorted(forbidden_literals or set()):
            if lit and lit.lower() in fname.lower():
                raise RuntimeError(f"Raw player handle leaked in asset filename: {fname}")


if __name__ == "__main__":
    main()
