# =============================================================================
# Dockerfile — budgets-home-lab-cost
# Image for the service that serves the cost of the home lab to Home Assistant.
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

# ==================== Service ====================
COPY home_lab_cost.py ./

# ==================== Runtime ====================
ENV PATH="/app/.venv/bin:$PATH"
EXPOSE 8080
USER nobody
ENTRYPOINT ["python", "-u", "/app/home_lab_cost.py"]
