#Dockerfile per il microservizio di ML Inference
#Usa l'immagine base python:3.12-slim
FROM python:3.12-slim 
#Imposta la directory di lavoro
WORKDIR /app
#Copia i file requirements.txt e feature_schema.json nella directory di lavoro
COPY requirements.txt .
#Installa le dipendenze FastAPI, uvicorn, sklearn
RUN pip install --no-cache-dir -r requirements.txt
#Copia i file feature_schema.json e pipeline.joblib nella directory di lavoro
COPY contracts/feature_schema.json contracts/feature_schema.json
COPY models/pipeline.joblib models/pipeline.joblib
#Copia il file api_predict.py nella directory di lavoro
COPY py/api/api_predict.py py/api/api_predict.py
#I log Python escono subito (utile con docker logs)
ENV PYTHONUNBUFFERED=1
#Documenta che il servizio ascolta sulla porta 8000
EXPOSE 8000
#Comando di avvio del container: lancia l’API su 0.0.0.0:8000 così è raggiungibile da fuori/altri container.
CMD ["uvicorn", "api_predict:app", "--app-dir", "py/api", "--host", "0.0.0.0", "--port", "8000"]

#docker build -f deploy/ml/Dockerfile -t parkinson-ml:mvp .
#docker run --rm -p 8000:8000 --name parkinson-ml parkinson-ml:mvp