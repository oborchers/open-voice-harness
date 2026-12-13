FROM python:3.13-slim-bookworm
COPY dist/distribution/ovh-linux-*.tar.gz* /opt/archives/
COPY install/ovh-installer.sh /opt/ovh-installer.sh
COPY tests/distribution/linux-smoke.py /opt/probe.py
CMD ["python3", "/opt/probe.py"]
