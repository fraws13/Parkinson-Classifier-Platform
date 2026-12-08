# Isolated Retraining Worker container (batch resource pool, RF-17 / SD-03)
FROM python:3.12-slim
WORKDIR /app
COPY deploy/retraining/requirements.txt ./worker-requirements.txt
RUN pip install --no-cache-dir -r worker-requirements.txt
COPY contracts/feature_schema.json contracts/feature_schema.json
COPY models/pipeline.joblib models/pipeline.joblib
COPY py/worker/retrain_worker.py py/worker/retrain_worker.py
ENV PYTHONUNBUFFERED=1
CMD ["python", "py/worker/retrain_worker.py"]
