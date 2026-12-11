FROM python:3.13-slim-bookworm
WORKDIR /opt/ovh
# The image architecture selects the already cross-compiled Linux archive.
ARG TARGETARCH
COPY dist/distribution/ovh-linux-*.tar.gz /tmp/archives/
RUN case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
    && tar -xzf "/tmp/archives/ovh-linux-$arch.tar.gz" -C /opt/ovh \
    && rm -rf /tmp/archives
COPY tests/distribution/linux-smoke.py /opt/probe.py
CMD ["python3", "/opt/probe.py"]
