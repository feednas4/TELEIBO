FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Install Python dependencies first so source changes do not invalidate the layer.
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend /app/backend
COPY frontend /app/frontend

# SQLite database, generated JWT secret and uploaded files live here.
# Mount a persistent volume in production.
RUN mkdir -p /app/backend/data /app/backend/uploads
VOLUME ["/app/backend/data", "/app/backend/uploads"]

EXPOSE 8000
WORKDIR /app/backend
CMD ["python", "run.py"]
