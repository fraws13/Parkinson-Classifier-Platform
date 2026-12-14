# Debian/glibc keeps the scientific wheels compatible with the approved bundle.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Only the worker owns the registry. GID 10003 grants read access to ML.
RUN groupadd --gid 10003 registry \
    && useradd --uid 10001 --gid registry --no-create-home --shell /usr/sbin/nologin appuser
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements.txt .
RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt \
    && pip check && pip uninstall -y pip
COPY contracts/feature_schema.json contracts/feature_schema.json
COPY models/pipeline.joblib models/pipeline.joblib
RUN chmod 0644 models/pipeline.joblib
COPY py/api/api_predict.py py/api/api_predict.py

USER appuser:registry
EXPOSE 8000
CMD ["uvicorn", "api_predict:app", "--app-dir", "py/api", "--host", "0.0.0.0", "--port", "8000"]
