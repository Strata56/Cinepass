from __future__ import annotations

import re
from typing import Any

from bson import ObjectId


class ValidationError(ValueError):
    pass


MOODS = {"happy", "emotional", "romantic", "excited", "relaxed", "adventurous", "family"}


def clean_text(value: Any, maximum: int) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:maximum]


def normalize_movie_title(value: str) -> str:
    return clean_text(value, 100).casefold()


def validate_movie_query(value: Any) -> str:
    query = clean_text(value, 100)
    if not query:
        raise ValidationError("Enter a movie name to search.")
    if len(query) < 2:
        raise ValidationError("Enter at least two characters to search.")
    return query


def validate_recommendation_input(payload: dict[str, Any]) -> dict[str, Any]:
    selected_raw = payload.get("selected_movies", [])
    selected_movies: list[str] = []
    if isinstance(selected_raw, list):
        for item in selected_raw:
            val = clean_text(item, 100)
            if val and val not in selected_movies:
                selected_movies.append(val)
    elif isinstance(selected_raw, str) and selected_raw.strip():
        for item in selected_raw.split(","):
            val = clean_text(item, 100)
            if val and val not in selected_movies:
                selected_movies.append(val)
    selected_movies = selected_movies[:15]

    watch_history_raw = payload.get("watch_history", [])
    watch_history: list[str] = []
    if isinstance(watch_history_raw, list):
        for item in watch_history_raw:
            val = clean_text(item, 100)
            if val and val not in watch_history:
                watch_history.append(val)
    watch_history = watch_history[:20]

    watch_genres_raw = payload.get("watch_history_genres", [])
    watch_history_genres: list[str] = []
    if isinstance(watch_genres_raw, list):
        for item in watch_genres_raw:
            val = clean_text(item, 60)
            if val and val not in watch_history_genres:
                watch_history_genres.append(val)
    watch_history_genres = watch_history_genres[:10]

    mood = clean_text(payload.get("mood"), 30)
    genre = clean_text(payload.get("genre"), 60)
    language = clean_text(payload.get("language"), 60)
    request = clean_text(payload.get("request"), 500)

    has_selection = len(selected_movies) > 0
    has_history = len(watch_history) > 0 or len(watch_history_genres) > 0
    has_mood = mood.casefold() in MOODS
    has_custom = any((genre, language, request))

    if not has_selection and not has_history and not has_mood and not has_custom:
        raise ValidationError("Select movies you like, build your watch history, or choose a mood.")

    return {
        "selected_movies": selected_movies,
        "watch_history": watch_history,
        "watch_history_genres": watch_history_genres,
        "mood": mood if has_mood else "Balanced / Any",
        "genre": genre or "Any",
        "language": language or "Any",
        "request": request or "None",
    }


def validate_summary_input(payload: dict[str, Any]) -> tuple[str, bool]:
    movie_id = clean_text(payload.get("movie_id"), 40)
    if not ObjectId.is_valid(movie_id):
        raise ValidationError("This movie could not be identified.")
    return movie_id, bool(payload.get("regenerate", False))


def validate_register_input(payload: dict[str, Any]) -> tuple[str, str, str]:
    if not isinstance(payload, dict):
        raise ValidationError("Invalid registration details.")

    name = clean_text(payload.get("name"), 50)
    email = clean_text(payload.get("email"), 100).lower()
    password = str(payload.get("password") or "")

    if not name or len(name) < 2:
        raise ValidationError("Please provide a name with at least 2 characters.")

    email_regex = r"^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$"
    if not email or not re.match(email_regex, email):
        raise ValidationError("Please enter a valid email address.")

    if len(password) < 6:
        raise ValidationError("Password must be at least 6 characters long.")
    if len(password) > 128:
        raise ValidationError("Password cannot exceed 128 characters.")

    return name, email, password


def validate_login_input(payload: dict[str, Any]) -> tuple[str, str]:
    if not isinstance(payload, dict):
        raise ValidationError("Invalid login details.")

    email = clean_text(payload.get("email"), 100).lower()
    password = str(payload.get("password") or "")

    if not email:
        raise ValidationError("Please enter your email.")
    if not password:
        raise ValidationError("Please enter your password.")

    return email, password
