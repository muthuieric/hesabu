# The database tools, plus encryption and a way to copy files to free online storage.
FROM postgres:16
RUN apt-get update && apt-get install -y --no-install-recommends rclone gnupg curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY deploy/backup.sh /backup.sh
ENTRYPOINT ["bash", "/backup.sh"]
