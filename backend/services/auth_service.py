from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, Optional

from bson import ObjectId
from pymongo.errors import DuplicateKeyError
from werkzeug.security import check_password_hash, generate_password_hash

from database import DatabaseUnavailable, get_movies_collection, get_users_collection


class AuthError(RuntimeError):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _sanitize_watch_history(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    cleaned: list[dict[str, Any]] = []
    seen_titles: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()[:120]
        if not title:
            continue
        key = title.casefold()
        if key in seen_titles:
            continue
        seen_titles.add(key)
        genres_raw = item.get("genres")
        genres = [str(g).strip()[:40] for g in genres_raw if str(g).strip()][:5] if isinstance(genres_raw, list) else []
        cleaned.append({
            "title": title,
            "year": str(item.get("year") or "").strip()[:20],
            "genres": genres or ["Cinema"],
            "watchedAt": str(item.get("watchedAt") or "").strip()[:40],
        })
        if len(cleaned) >= 30:
            break
    return cleaned


def _hydrate_legacy_library(doc: dict[str, Any], users_coll) -> dict[str, Any]:
    """Ensure older user docs without library_movies initialize from their own watchlist/likes."""
    if "library_movies" in doc and isinstance(doc.get("library_movies"), list):
        return doc

    library_ids: list[str] = []
    try:
        movies_coll = get_movies_collection()
        for wid in doc.get("watchlist", []) or []:
            wid_str = str(wid).strip()
            if wid_str and ObjectId.is_valid(wid_str):
                if movies_coll.find_one({"_id": ObjectId(wid_str)}, {"_id": 1}):
                    if wid_str not in library_ids:
                        library_ids.append(wid_str)

        for title in doc.get("liked_movies", []) or []:
            clean_title = str(title).strip()
            if clean_title:
                matched = movies_coll.find_one(
                    {"title": {"$regex": f"^{re.escape(clean_title)}$", "$options": "i"}},
                    {"_id": 1},
                )
                if matched:
                    mid = str(matched["_id"])
                    if mid not in library_ids:
                        library_ids.append(mid)
    except Exception as exc:
        print(f"[auth_service] Legacy library hydration notice: {exc}", flush=True)

    doc["library_movies"] = library_ids
    if "watch_history" not in doc or not isinstance(doc.get("watch_history"), list):
        doc["watch_history"] = []
    try:
        users_coll.update_one(
            {"_id": doc["_id"]},
            {"$set": {"library_movies": library_ids, "watch_history": doc["watch_history"]}},
        )
    except Exception:
        pass
    return doc


def serialize_user(doc: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(doc.get("_id") or doc.get("id")),
        "name": doc.get("name", "User"),
        "email": doc.get("email", ""),
        "watchlist": doc.get("watchlist", []) if isinstance(doc.get("watchlist"), list) else [],
        "liked_movies": doc.get("liked_movies", []) if isinstance(doc.get("liked_movies"), list) else [],
        "watch_history": _sanitize_watch_history(doc.get("watch_history")),
        "library_movies": [str(m) for m in (doc.get("library_movies") or []) if m] if isinstance(doc.get("library_movies"), list) else [],
        "created_at": doc.get("created_at").isoformat() if isinstance(doc.get("created_at"), datetime) else str(doc.get("created_at") or ""),
    }


def register_user(name: str, email: str, password: str) -> dict[str, Any]:
    try:
        users_coll = get_users_collection()
    except Exception as exc:
        raise AuthError("Authentication service is temporarily unavailable. Please try again shortly.") from exc

    existing = users_coll.find_one({"email": email})
    if existing:
        raise AuthError("An account with this email address already exists. Please sign in instead.")

    password_hash = generate_password_hash(password)
    user_doc = {
        "name": name,
        "email": email,
        "password_hash": password_hash,
        "watchlist": [],
        "liked_movies": [],
        "watch_history": [],
        "library_movies": [],
        "created_at": _now(),
        "last_login": _now(),
    }

    try:
        result = users_coll.insert_one(user_doc)
        user_doc["_id"] = result.inserted_id
        return serialize_user(user_doc)
    except DuplicateKeyError as exc:
        raise AuthError("An account with this email address already exists. Please sign in instead.") from exc
    except Exception as exc:
        raise AuthError("Could not create your account. Please try again.") from exc


def login_user(email: str, password: str) -> dict[str, Any]:
    try:
        users_coll = get_users_collection()
    except Exception as exc:
        raise AuthError("Authentication service is temporarily unavailable. Please try again shortly.") from exc

    user = users_coll.find_one({"email": email})
    if not user or not user.get("password_hash"):
        raise AuthError("Invalid email or password.")

    if not check_password_hash(user["password_hash"], password):
        raise AuthError("Invalid email or password.")

    user = _hydrate_legacy_library(user, users_coll)
    try:
        users_coll.update_one({"_id": user["_id"]}, {"$set": {"last_login": _now()}})
    except Exception:
        pass

    return serialize_user(user)


def get_user_by_id(user_id: str) -> Optional[dict[str, Any]]:
    if not user_id or not ObjectId.is_valid(user_id):
        return None

    try:
        users_coll = get_users_collection()
        user = users_coll.find_one({"_id": ObjectId(user_id)})
        if user:
            user = _hydrate_legacy_library(user, users_coll)
            return serialize_user(user)
    except Exception as exc:
        print(f"[auth_service] Error getting user {user_id}: {exc}", flush=True)

    return None


def add_movie_to_user_library(user_id: str, movie_id: str) -> None:
    if not user_id or not movie_id or not ObjectId.is_valid(user_id):
        return
    try:
        users_coll = get_users_collection()
        users_coll.update_one(
            {"_id": ObjectId(user_id)},
            {"$addToSet": {"library_movies": str(movie_id)}, "$set": {"updated_at": _now()}},
        )
    except Exception as exc:
        print(f"[auth_service] Error adding movie {movie_id} to user {user_id}: {exc}", flush=True)


def sync_user_data(
    user_id: str,
    watchlist: Optional[list[str]] = None,
    liked_movies: Optional[list[str]] = None,
    watch_history: Optional[list[dict[str, Any]]] = None,
    library_movies: Optional[list[str]] = None,
) -> Optional[dict[str, Any]]:
    if not user_id or not ObjectId.is_valid(user_id):
        return None

    updates: dict[str, Any] = {"updated_at": _now()}
    if watchlist is not None and isinstance(watchlist, list):
        updates["watchlist"] = list(dict.fromkeys(str(w) for w in watchlist if w))[:200]
    if liked_movies is not None and isinstance(liked_movies, list):
        updates["liked_movies"] = list(dict.fromkeys(str(m) for m in liked_movies if m))[:100]
    if watch_history is not None:
        updates["watch_history"] = _sanitize_watch_history(watch_history)
    if library_movies is not None and isinstance(library_movies, list):
        updates["library_movies"] = list(dict.fromkeys(str(m) for m in library_movies if m))[:200]

    try:
        users_coll = get_users_collection()
        if liked_movies:
            try:
                movies_coll = get_movies_collection()
                existing_user = users_coll.find_one({"_id": ObjectId(user_id)}, {"library_movies": 1})
                merged_lib = list(dict.fromkeys(
                    updates.get("library_movies")
                    if "library_movies" in updates
                    else (existing_user.get("library_movies", []) if existing_user else [])
                ))
                for title in updates["liked_movies"]:
                    matched = movies_coll.find_one(
                        {"title": {"$regex": f"^{re.escape(title)}$", "$options": "i"}},
                        {"_id": 1},
                    )
                    if matched:
                        mid = str(matched["_id"])
                        if mid not in merged_lib:
                            merged_lib.append(mid)
                updates["library_movies"] = merged_lib[:200]
            except Exception:
                pass

        users_coll.update_one({"_id": ObjectId(user_id)}, {"$set": updates})
        user = users_coll.find_one({"_id": ObjectId(user_id)})
        if user:
            return serialize_user(user)
    except Exception as exc:
        print(f"[auth_service] Error syncing user data {user_id}: {exc}", flush=True)

    return None
