from __future__ import annotations

import sys
from pathlib import Path

# Ensure backend directory is in python search path
_backend_path = str(Path(__file__).resolve().parent)
if _backend_path not in sys.path:
    sys.path.insert(0, _backend_path)

from flask import Flask, jsonify, render_template, request, session

from config import Config
from database import DatabaseUnavailable, initialize_database, get_movies_collection
from services.auth_service import (
    AuthError,
    add_movie_to_user_library,
    get_user_by_id,
    login_user,
    register_user,
    sync_user_data,
)
from services.movie_scraper import ScraperError
from services.movie_service import get_movie, list_movies, save_summary, search_or_scrape_movie
from services.recommendation_service import RecommendationError, get_recommendations
from services.summary_service import SummaryError, generate_summary
from utils.validators import (
    ValidationError,
    validate_login_input,
    validate_movie_query,
    validate_recommendation_input,
    validate_register_input,
    validate_summary_input,
)


def error(message: str, status: int = 400):
    return jsonify({"success": False, "message": message}), status


def json_body() -> dict:
    if not request.is_json:
        raise ValidationError("Send a JSON request.")
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        raise ValidationError("Send a valid JSON object.")
    return payload


def create_app() -> Flask:
    Config.validate()
    backend_dir = Path(__file__).resolve().parent
    root_dir = backend_dir.parent
    frontend_dir = root_dir / "frontend"

    template_dir = frontend_dir / "templates" if (frontend_dir / "templates").exists() else backend_dir / "templates"
    static_dir = frontend_dir / "static" if (frontend_dir / "static").exists() else backend_dir / "static"

    app = Flask(
        __name__,
        template_folder=str(template_dir),
        static_folder=str(static_dir),
    )
    app.config.from_object(Config)
    app.secret_key = app.config.get("SECRET_KEY", "cinesuggest-secret-key-salt")
    app.config.update(
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        TEMPLATES_AUTO_RELOAD=True,
    )
    initialize_database(app)

    @app.get("/")
    def index():
        user_id = session.get("user_id")
        is_authenticated = bool(user_id and get_user_by_id(user_id))
        if user_id and not is_authenticated:
            session.pop("user_id", None)
        return render_template("index.html", app_name=app.config["APP_NAME"], is_authenticated=is_authenticated)

    @app.get("/api/backdrop-movies")
    def backdrop_movies():
        from services.movie_scraper import fetch_live_movie_posters
        posters = fetch_live_movie_posters(timeout=min(8, app.config["REQUEST_TIMEOUT_SECONDS"]))
        proxied = [
            {
                "title": p.get("title", ""),
                "year": p.get("year", ""),
                "image_url": f"/api/backdrop-image/{idx}",
            }
            for idx, p in enumerate(posters)
        ]
        return jsonify({"success": True, "movies": proxied})

    @app.get("/api/backdrop-image/<int:index>")
    def backdrop_image(index: int):
        from flask import Response
        from services.movie_scraper import get_backdrop_image_by_index
        result = get_backdrop_image_by_index(index, timeout=min(8, app.config["REQUEST_TIMEOUT_SECONDS"]))
        if not result:
            return error("Image not found.", 404)
        data, mimetype = result
        resp = Response(data, mimetype=mimetype)
        resp.headers["Cache-Control"] = "public, max-age=3600"
        return resp

    @app.get("/api/movies")
    def movies():
        try:
            limit = max(1, min(int(request.args.get("limit", 100)), 200))
        except ValueError:
            limit = 100
        genre = request.args.get("genre", "").strip()
        language = request.args.get("language", "").strip()
        search_query = request.args.get("search", "").strip()
        sort_by = request.args.get("sort_by", "for_you").strip()
        try:
            min_rating = float(request.args.get("min_rating", 0))
        except ValueError:
            min_rating = 0.0
        try:
            user_id = session.get("user_id")
            if user_id:
                active_user = get_user_by_id(user_id)
                if active_user:
                    return jsonify({
                        "success": True,
                        "movies": list_movies(
                            limit,
                            genre=genre,
                            language=language,
                            min_rating=min_rating,
                            search=search_query,
                            sort_by=sort_by,
                            user=active_user,
                        ),
                    })
                session.pop("user_id", None)
            guest_ids = session.get("guest_library_movies", [])
            return jsonify({
                "success": True,
                "movies": list_movies(
                    limit,
                    genre=genre,
                    language=language,
                    min_rating=min_rating,
                    search=search_query,
                    sort_by=sort_by,
                    guest_ids=guest_ids,
                ),
            })
        except DatabaseUnavailable:
            return jsonify({"success": True, "movies": [], "database_offline": True})

    @app.get("/api/stats")
    def stats():
        try:
            coll = get_movies_collection()
            count = coll.count_documents({})
            all_genres = coll.distinct("genres")
            flat_genres = set()
            for g in all_genres:
                if isinstance(g, list):
                    flat_genres.update(g)
                elif isinstance(g, str) and g and g != "Not available":
                    flat_genres.add(g)
            return jsonify({
                "success": True,
                "total_movies": count,
                "genres": sorted(g for g in flat_genres if g and g != "Not available"),
                "ai_enabled": bool(app.config.get("OPENROUTER_API_KEY")),
            })
        except Exception:
            return jsonify({
                "success": True,
                "total_movies": 0,
                "genres": [],
                "ai_enabled": bool(app.config.get("OPENROUTER_API_KEY")),
            })

    @app.post("/api/search")
    def search():
        try:
            query = validate_movie_query(json_body().get("query"))
            movie, source = search_or_scrape_movie(query, app.config["REQUEST_TIMEOUT_SECONDS"])
            if not movie:
                return error("Movie information could not be found.", 404)
            user_id = session.get("user_id")
            if user_id and movie.get("id"):
                add_movie_to_user_library(user_id, movie["id"])
            elif movie.get("id"):
                guest_lib = list(session.get("guest_library_movies", []))
                if movie["id"] not in guest_lib:
                    guest_lib.append(movie["id"])
                session["guest_library_movies"] = guest_lib[-100:]
                session.modified = True
            return jsonify({"success": True, "movie": movie, "source": source})
        except ValidationError as exc:
            return error(str(exc))
        except (DatabaseUnavailable, ScraperError):
            try:
                from services.movie_scraper import NotAMovieOrSeriesError, scrape_movie
                raw = scrape_movie(query, app.config["REQUEST_TIMEOUT_SECONDS"])
                if raw and raw.get("title"):
                    return jsonify({"success": True, "movie": raw, "source": "scraped"})
            except NotAMovieOrSeriesError as err:
                return error(str(err))
            except Exception:
                pass
            return error("Movie information could not be found.", 404)

    @app.post("/api/recommend")
    def recommend():
        try:
            preferences = validate_recommendation_input(json_body())
            result = get_recommendations(preferences)
            return jsonify({
                "success": True,
                "taste_summary": result.get("taste_summary", ""),
                "recommendations": result.get("recommendations", []),
            })
        except ValidationError as exc:
            return error(str(exc))
        except RecommendationError as exc:
            return error(str(exc), 503)

    @app.post("/api/summary")
    def summary():
        try:
            movie_id, regenerate = validate_summary_input(json_body())
            movie = get_movie(movie_id)
            if not movie:
                return error("Movie information could not be found.", 404)
            if movie.get("ai_summary") and not regenerate:
                result = {
                    "title": movie["title"],
                    "summary": movie["ai_summary"],
                    "genre": movie.get("summary_genre") or "Not available",
                    "mood": movie.get("summary_mood") or "Not available",
                    "suitable_for": movie.get("summary_suitable_for") or "Not available",
                }
                return jsonify({"success": True, "result": result, "provider": movie.get("summary_provider"), "source": "database"})
            result, provider = generate_summary(movie)
            save_summary(movie_id, result, provider)
            return jsonify({"success": True, "result": result, "provider": provider, "source": "generated"})
        except ValidationError as exc:
            return error(str(exc))
        except DatabaseUnavailable:
            return error("The movie database is currently unavailable.", 503)
        except SummaryError as exc:
            return error(str(exc), 503)

    # ── User Authentication Endpoints ──
    @app.post("/api/auth/register")
    def auth_register():
        try:
            name, email, password = validate_register_input(json_body())
            user = register_user(name, email, password)
            guest_lib = session.pop("guest_library_movies", None)
            session["user_id"] = user["id"]
            if isinstance(guest_lib, list) and guest_lib:
                updated = sync_user_data(user["id"], library_movies=[str(i) for i in guest_lib if i])
                if updated:
                    user = updated
            return jsonify({"success": True, "user": user, "message": f"Welcome to CinePass, {name}!"})
        except ValidationError as exc:
            return error(str(exc), 400)
        except AuthError as exc:
            return error(str(exc), 409 if "already exists" in str(exc) else 400)
        except Exception:
            return error("Could not complete registration. Please try again.", 500)

    @app.post("/api/auth/login")
    def auth_login():
        try:
            email, password = validate_login_input(json_body())
            user = login_user(email, password)
            session.pop("guest_library_movies", None)
            session["user_id"] = user["id"]
            return jsonify({"success": True, "user": user, "message": f"Welcome back, {user['name']}!"})
        except ValidationError as exc:
            return error(str(exc), 400)
        except AuthError as exc:
            return error(str(exc), 401)
        except Exception:
            return error("Could not sign in. Please try again.", 500)

    @app.post("/api/auth/logout")
    def auth_logout():
        session.pop("user_id", None)
        session.pop("guest_library_movies", None)
        return jsonify({"success": True, "message": "Signed out successfully."})

    @app.get("/api/auth/me")
    def auth_me():
        user_id = session.get("user_id")
        if not user_id:
            return jsonify({"success": True, "user": None})
        user = get_user_by_id(user_id)
        if not user:
            session.pop("user_id", None)
            return jsonify({"success": True, "user": None})
        return jsonify({"success": True, "user": user})

    @app.post("/api/auth/sync")
    def auth_sync():
        user_id = session.get("user_id")
        if not user_id:
            return jsonify({"success": True, "user": None, "synced": False})
        try:
            body = json_body()
            watchlist = body.get("watchlist")
            liked_movies = body.get("liked_movies")
            watch_history = body.get("watch_history")
            library_movies = body.get("library_movies")
            user = sync_user_data(
                user_id,
                watchlist=watchlist,
                liked_movies=liked_movies,
                watch_history=watch_history,
                library_movies=library_movies,
            )
            return jsonify({"success": True, "user": user, "synced": True})
        except Exception:
            return jsonify({"success": False, "message": "Could not sync data."}), 500

    return app


app = create_app()


if __name__ == "__main__":
    import os
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port, debug=app.config["DEBUG"])
