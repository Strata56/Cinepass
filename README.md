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

1. Clone the repository and enter the project directory:
   ```bash
   git clone https://github.com/Strata56/Cinepass.git
   cd Cinepass
   ```

2. Create and activate a virtual environment, then install dependencies:
   ```bash
   python -m venv venv
   # Windows PowerShell: .\venv\Scripts\Activate.ps1
   # macOS/Linux: source venv/bin/activate
   pip install -r requirements.txt
   ```

3. Copy `.env.example` to `.env` and set your environment variables (such as `MONGODB_URI`).

4. Run the server:
   ```bash
   python app.py
   ```
   *(For production, use `gunicorn app:app`)*

5. Open your browser and navigate to:
   ```text
   http://127.0.0.1:5000
   ```
