"""Create a disposable local test bucket through the official AWS SDK for Python."""

import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

endpoint = os.environ.get("ISLUNE_TEST_S3_ENDPOINT", "http://127.0.0.1:9000")
bucket = os.environ.get("ISLUNE_TEST_S3_BUCKET", "islune-test")
if urllib.parse.urlparse(endpoint).hostname not in {"127.0.0.1", "localhost", "::1"}:
    raise ValueError("This helper only creates buckets on the isolated local test server.")
if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", bucket):
    raise ValueError("Invalid test bucket name.")

deadline = time.monotonic() + 60
while True:
    try:
        with urllib.request.urlopen(endpoint + "/minio/health/ready", timeout=2) as response:
            if response.status == 200:
                break
    except (urllib.error.URLError, TimeoutError):
        pass
    if time.monotonic() >= deadline:
        raise RuntimeError("The isolated MinIO instance did not become ready.")
    time.sleep(0.25)

client = boto3.client(
    "s3", endpoint_url=endpoint, region_name="us-east-1",
    aws_access_key_id=os.environ["ISLUNE_TEST_S3_ACCESS_KEY"],
    aws_secret_access_key=os.environ["ISLUNE_TEST_S3_SECRET_KEY"],
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
)
try:
    client.create_bucket(Bucket=bucket)
except ClientError as error:
    if error.response["Error"]["Code"] not in {"BucketAlreadyOwnedByYou", "BucketAlreadyExists"}:
        raise
print("Isolated local S3 test bucket is ready.")
