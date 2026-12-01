from __future__ import annotations

import re
from datetime import datetime, timezone

from bson import ObjectId
from pymongo.errors import DuplicateKeyError, PyMongoError

from database import DatabaseUnavailable, get_movies_collection
from services.movie_scraper import NotAMovieOrSeriesError, normalize_movie_data, scrape_movie
from utils.serializers import serialize_movie
from utils.validators import ValidationError, normalize_movie_title


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _get_fallback_movies() -> list[dict]:
    try:
        from seed_database import MOVIES, make_movie
        fallback = []
        for idx, m in enumerate(MOVIES, start=1):
            doc = make_movie(m)
            doc["id"] = f"seed_{idx}"
            doc["_id"] = doc["id"]
            fallback.append(normalize_movie_data(doc))
        return fallback
    except Exception as exc:
        print(f"[movie_service] Fallback load notice: {exc}", flush=True)
        return []


def _user_liking_score(
    movie: dict,
    liked_titles: set[str],
    watchlist_ids: set[str],
    liked_genres: set[str],
    liked_directors: set[str],
) -> float:
    score = 0.0
    title_cf = str(movie.get("title") or "").strip().casefold()
    mid = str(movie.get("id") or "")
    if title_cf and title_cf in liked_titles:
        score += 60.0
    if mid and mid in watchlist_ids:
        score += 20.0
    for g in movie.get("genres") or []:
        g_cf = str(g).strip().casefold()
        if g_cf and g_cf not in {"cinema", "not available"} and g_cf in liked_genres:
            score += 25.0
    director_cf = str(movie.get("director") or "").strip().casefold()
    if director_cf and director_cf != "not available" and director_cf in liked_directors:
        score += 15.0
    rating = movie.get("rating")
    if isinstance(rating, (int, float)):
        score += float(rating) * 0.5
    return score


def list_movies(
    limit: int = 100,
    genre: str = "",
    language: str = "",
    min_rating: float = 0.0,
    search: str = "",
    sort_by: str = "newest",
    user: dict | None = None,
    guest_ids: list[str] | None = None,
) -> list[dict]:
    try:
        query_filter: dict = {}
        if genre:
            query_filter["genres"] = {"$regex": f"^{re.escape(genre)}$", "$options": "i"}
        if language:
            query_filter["language"] = {"$regex": re.escape(language), "$options": "i"}
        if min_rating > 0:
            query_filter["rating"] = {"$gte": min_rating}
        if search:
            query_filter["title"] = {"$regex": re.escape(search), "$options": "i"}

        coll = get_movies_collection()

        # Scope movies to the active user (or guest session) when requested
        liked_titles: set[str] = set()
        watchlist_ids: set[str] = set()
        liked_genres: set[str] = set()
        liked_directors: set[str] = set()

        if user is not None:
            lib_ids = [str(i) for i in (user.get("library_movies") or []) if i]
            watchlist_ids = {str(i) for i in (user.get("watchlist") or []) if i}
            all_ids = list(dict.fromkeys(lib_ids + list(watchlist_ids)))

            liked_titles = {str(t).strip().casefold() for t in (user.get("liked_movies") or []) if str(t).strip()}
            history_items = user.get("watch_history") or []
            history_titles = {str(h.get("title") or "").strip().casefold() for h in history_items if isinstance(h, dict) and h.get("title")}
            all_user_titles = liked_titles | history_titles

            for h in history_items:
                if isinstance(h, dict):
                    for g in h.get("genres") or []:
                        g_cf = str(g).strip().casefold()
                        if g_cf and g_cf not in {"cinema", "not available"}:
                            liked_genres.add(g_cf)

            # Infer liked genres & directors from DB records matching user's liked/watched titles
            if all_user_titles:
                title_regexes = [re.compile(f"^{re.escape(t)}$", re.IGNORECASE) for t in all_user_titles]
                for ref in coll.find({"title": {"$in": title_regexes}}):
                    ref_norm = normalize_movie_data(ref)
                    for g in ref_norm.get("genres") or []:
                        g_cf = str(g).strip().casefold()
                        if g_cf and g_cf not in {"cinema", "not available"}:
                            liked_genres.add(g_cf)
                    d_cf = str(ref_norm.get("director") or "").strip().casefold()
                    if d_cf and d_cf != "not available":
                        liked_directors.add(d_cf)

            if not all_ids and not all_user_titles and not liked_genres:
                return []

            or_clauses: list[dict] = []
            valid_oids = [ObjectId(i) for i in all_ids if ObjectId.is_valid(i)]
            if valid_oids:
                or_clauses.append({"_id": {"$in": valid_oids}})
            if all_user_titles:
                or_clauses.append({"title": {"$in": [re.compile(f"^{re.escape(t)}$", re.IGNORECASE) for t in all_user_titles]}})
            if liked_genres:
                or_clauses.append({"genres": {"$in": [re.compile(f"^{re.escape(g)}$", re.IGNORECASE) for g in liked_genres]}})

            if not or_clauses:
                return []
            if query_filter:
                query_filter = {"$and": [query_filter, {"$or": or_clauses}]}
            else:
                query_filter = {"$or": or_clauses}

        elif guest_ids is not None:
            valid_oids = [ObjectId(i) for i in guest_ids if ObjectId.is_valid(str(i))]
            if not valid_oids:
                return []
            if query_filter:
                query_filter = {"$and": [query_filter, {"_id": {"$in": valid_oids}}]}
            else:
                query_filter = {"_id": {"$in": valid_oids}}

        cursor = coll.find(query_filter)

        if sort_by == "rating_desc":
            cursor = cursor.sort("rating", -1)
        elif sort_by == "year_desc":
            cursor = cursor.sort("year", -1)
        elif sort_by == "title_asc":
            cursor = cursor.sort("title", 1)
        else:
            cursor = cursor.sort("updated_at", -1)

        result = [serialize_movie(normalize_movie_data(movie)) for movie in cursor.limit(limit)]

        if user is not None and sort_by in {"for_you", "newest", ""}:
            has_prefs = bool(liked_titles or watchlist_ids or liked_genres)
            if has_prefs:
                result.sort(
                    key=lambda m: _user_liking_score(m, liked_titles, watchlist_ids, liked_genres, liked_directors),
                    reverse=True,
                )

        return result
    except Exception as exc:
        print(f"[movie_service] Database query notice: {exc}", flush=True)
        return []


def get_movie(movie_id: str) -> dict | None:
    try:
        if ObjectId.is_valid(movie_id):
            movie = get_movies_collection().find_one({"_id": ObjectId(movie_id)})
            if movie:
                return serialize_movie(normalize_movie_data(movie))
        elif movie_id:
            movie = get_movies_collection().find_one({"_id": movie_id})
            if movie:
                return serialize_movie(normalize_movie_data(movie))
    except Exception as exc:
        print(f"[movie_service] DB notice on movie {movie_id}: {exc}", flush=True)

    return None


def search_or_scrape_movie(query: str, timeout: int) -> tuple[dict | None, str]:
    normalized = normalize_movie_title(query)
    clean_query = query.strip()
    try:
        collection = get_movies_collection()
        # 1. Exact normalized match
        existing = collection.find_one({"normalized_title": normalized})
        if existing:
            return serialize_movie(normalize_movie_data(existing)), "database"
        # 2. Case-insensitive exact or partial match on title
        matched = collection.find_one({"title": {"$regex": f"^{re.escape(clean_query)}$", "$options": "i"}})
        if not matched:
            matched = collection.find_one({"title": {"$regex": re.escape(clean_query), "$options": "i"}})
        if matched:
            return serialize_movie(normalize_movie_data(matched)), "database"
    except Exception as exc:
        print(f"[movie_service] DB search notice: {exc}", flush=True)

    try:
        raw_scraped = scrape_movie(query, timeout)
    except NotAMovieOrSeriesError as exc:
        raise ValidationError(str(exc)) from exc

    scraped = normalize_movie_data(raw_scraped or {})
    if not scraped or not scraped.get("title"):
        return None, "scraped"
    scraped.update({
        "normalized_title": normalized,
        "ai_summary": None,
        "summary_genre": None,
        "summary_mood": None,
        "summary_suitable_for": None,
        "summary_provider": None,
        "created_at": _now(),
        "updated_at": _now(),
    })
    try:
        collection = get_movies_collection()
        result = collection.update_one({"normalized_title": normalized}, {"$setOnInsert": scraped}, upsert=True)
        if result.upserted_id:
            scraped["_id"] = result.upserted_id
            return serialize_movie(normalize_movie_data(scraped)), "scraped"
        existing = collection.find_one({"normalized_title": normalized})
        if existing:
            return serialize_movie(normalize_movie_data(existing)), "database"
        return serialize_movie(normalize_movie_data(scraped)), "scraped"
    except Exception:
        scraped["id"] = "scraped_" + re.sub(r"\W+", "_", scraped["title"])
        return scraped, "scraped"


def save_summary(movie_id: str, summary: dict[str, str], provider: str) -> None:
    try:
        if ObjectId.is_valid(movie_id):
            get_movies_collection().update_one(
                {"_id": ObjectId(movie_id)},
                {"$set": {
                    "ai_summary": summary["summary"],
                    "summary_genre": summary["genre"],
                    "summary_mood": summary["mood"],
                    "summary_suitable_for": summary["suitable_for"],
                    "summary_provider": provider,
                    "updated_at": _now(),
                }},
            )
    except Exception as exc:
        print(f"[movie_service] Notice: Could not cache summary to DB: {exc}", flush=True)
