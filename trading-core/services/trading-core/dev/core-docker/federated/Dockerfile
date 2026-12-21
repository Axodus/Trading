FROM wp00-canonical-market:locked
WORKDIR /app
COPY api/ /app/
COPY hummingbot.whl /tmp/hummingbot.whl
RUN /opt/conda/envs/wp00/bin/python -c "import zipfile; zipfile.ZipFile('/tmp/hummingbot.whl').extractall('/opt/axodus-core')" && rm /tmp/hummingbot.whl
ENV PYTHONPATH=/opt/axodus-core:/app PYTHONDONTWRITEBYTECODE=1 AXODUS_FED_M1_TRANSPORT_ENABLED=0
USER 65534:65534
ENTRYPOINT ["/opt/conda/envs/wp00/bin/python", "-m", "uvicorn", "market_data_app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
