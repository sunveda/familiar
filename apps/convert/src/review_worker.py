"""One synthetic lesson per private pipe. No network, media or file inputs."""

import json
import sys
from pathlib import Path

# Isolated mode omits the current directory and PYTHONPATH.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from familiar_convert.backend import MockBackend, StageContext, StageResult
from familiar_convert.jobs import queue_convert_job_in_store
from familiar_convert.runner import run_convert_job
from familiar_convert.store import ConvertStore


class ReviewBackend(MockBackend):
    """A local grant is required immediately before each placeholder stage."""

    def _run(self, ctx: StageContext) -> StageResult:
        print(ctx.stage, flush=True)
        if sys.stdin.buffer.readline(8) != b"allow\n":
            raise PermissionError()
        return super()._run(ctx)


def prepare() -> bool:
    data = json.loads(sys.stdin.buffer.readline(65537))
    consent = data["consent"]
    if consent.get("affirmationMethod") != "explicit_ui":
        return False
    store = ConvertStore(enrollments=[data["enrollment"]], consents=[consent])
    queued = queue_convert_job_in_store(
        store,
        job_id=data["jobId"],
        family_id=data["familyId"],
        guardian_id=data["requesterId"],
        target_enrollment_id=data["targetId"],
    )
    if not queued["ok"]:
        return False
    backend = ReviewBackend()
    result = run_convert_job(store, data["jobId"], backend, family_id=data["familyId"])
    return (
        result["ok"]
        and result["value"]["job"]["status"] == "needs_review"
        and backend.calls == [("voice", data["jobId"]), ("face", data["jobId"])]
    )


if __name__ == "__main__":
    try:
        success = prepare()
    except Exception:
        success = False
    sys.exit(0 if success else 1)
