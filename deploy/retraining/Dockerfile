# Same Python and glibc ABI as the online model loader.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS base
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# One-shot metadata migration only. No application, model, credentials or pip dependencies.
FROM base AS registry-init
RUN pip uninstall -y pip
COPY deploy/retraining/init_registry.py /init_registry.py
USER 0:10003
ENTRYPOINT ["python", "-I", "-B", "-S", "/init_registry.py"]

FROM base AS worker
# UID 10002 is the only registry writer. ML shares the read-only group.
RUN groupadd --gid 10003 registry \
    && useradd --uid 10002 --gid registry --no-create-home --shell /usr/sbin/nologin appuser
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY deploy/retraining/requirements.txt ./worker-requirements.txt
RUN pip install --no-cache-dir --only-binary=:all: -r worker-requirements.txt \
    && pip check && pip uninstall -y pip
COPY contracts/feature_schema.json contracts/feature_schema.json
# copy2 preserves the file mode when seeding. Leave the parent directory traversable.
COPY models/pipeline.joblib models/pipeline.joblib
RUN chgrp registry models/pipeline.joblib && chmod 0640 models/pipeline.joblib
COPY py/worker/retrain_worker.py py/worker/retrain_worker.py

USER appuser:registry
CMD ["python", "py/worker/retrain_worker.py"]
