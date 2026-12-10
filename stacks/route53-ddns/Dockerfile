# =============================================================================
# Dockerfile — route53-ddns
# Image for the Route 53 dynamic DNS updater.
# =============================================================================

# ==================== Base image ====================
FROM python:3.13-alpine

# ==================== uv ====================
COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /bin/uv
ENV UV_PYTHON_DOWNLOADS=never

# ==================== Dependencies ====================
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-cache

# ==================== Updater ====================
COPY r53_ddns.py ./

# ==================== Runtime ====================
ENV PATH="/app/.venv/bin:$PATH"
USER nobody
ENTRYPOINT ["python", "-u", "/app/r53_ddns.py"]
