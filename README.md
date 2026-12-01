# CinePass — Personal Movie Buddy

CinePass is a dark editorial movie and series discovery platform with dedicated `backend/` and `frontend/` folders. It features a live diagonal movie-poster sign-in backdrop, per-user personalized libraries and watchlists stored in MongoDB, live Wikipedia metadata and poster lookup (movies & series only), YouTube trailer links, and tailored recommendations & spoiler-free overviews.

---

## 📁 Project Structure

```text
cinesuggeset/
├── app.py                    # WSGI entry point (gunicorn app:app)
├── backend/                  # Python backend application & logic
│   ├── app.py                # Flask routes and API endpoints
│   ├── config.py             # Configuration and environment loader
│   ├── database.py           # MongoDB connection and indexing
│   ├── services/             # Core business logic
│   │   ├── auth_service.py   # User accounts & per-user preferences
│   │   ├── movie_scraper.py  # Wikipedia API, actor rejection & backdrop cache
│   │   ├── movie_service.py  # Database query, user scoping & caching service
│   │   ├── recommendation_service.py # Tailored recommendation engine
│   │   └── summary_service.py # Spoiler-free overview generator
│   └── utils/
│       ├── serializers.py    # BSON / ObjectId serializer
│       └── validators.py     # Request input validation
├── frontend/                 # Frontend templates & static assets
│   ├── static/
│   │   ├── css/style.css     # Editorial cinema design system
│   │   ├── js/app.js         # Reactive UI, auth landing & API controller
│   │   └── images/           # Placeholder SVGs
│   └── templates/
│       └── index.html        # Single-page interface
├── requirements.txt          # Python dependencies
├── Procfile                  # Cloud deployment command
├── Dockerfile                # Docker build configuration
├── .dockerignore             # Docker build exclusions
├── .gitignore                # Git exclusions
├── .env.example              # Environment variables template
└── README.md                 # Project documentation
```

---

## 🚀 How to Run

1. Open PowerShell or Command Prompt in the project folder:
   ```powershell
   cd C:\Users\HP\Downloads\ezyZip\cinesuggeset
   ```

2. Activate the virtual environment:
   ```powershell
   .\venv\Scripts\activate
   ```

3. Run the server:
   ```powershell
   python app.py
   ```
   *(For production, use `gunicorn app:app`)*

4. Open your browser and navigate to:
   ```
   http://127.0.0.1:5000
   ```
