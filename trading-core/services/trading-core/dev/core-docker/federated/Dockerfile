FROM wp00-canonical-market:locked
WORKDIR /app
COPY api/config.py api/deps.py api/market_data_app.py ./
COPY api/models ./models
COPY api/routers ./routers
COPY api/services ./services
COPY api/utils ./utils
COPY api/database ./database
COPY hummingbot.whl /tmp/hummingbot.whl
RUN /opt/conda/envs/wp00/bin/python -c "import zipfile; zipfile.ZipFile('/tmp/hummingbot.whl').extractall('/opt/axodus-core')" && rm /tmp/hummingbot.whl
ENV PYTHONPATH=/opt/axodus-core:/app PYTHONDONTWRITEBYTECODE=1 AXODUS_FED_M1_TRANSPORT_ENABLED=0
USER 65534:65534
ENTRYPOINT ["/opt/conda/envs/wp00/bin/python", "-m", "uvicorn", "market_data_app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
