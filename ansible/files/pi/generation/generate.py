"""Local Apple Silicon generators. The caller owns a private working directory."""
import json
from pathlib import Path
import runpy
import sys
import subprocess

from huggingface_hub import snapshot_download

BASE = Path(__file__).resolve().parent
IMAGE_REPO = "filipstrand/Z-Image-Turbo-mflux-4bit"
VIDEO_REPO = "Wan-AI/Wan2.1-T2V-1.3B"


def image(job):
    weights = snapshot_download(
        IMAGE_REPO,
        revision="b3a8f31115a11f2f9e2fa0bfbc8d78dcc3e6568b",
        ignore_patterns=[".DS_Store", "README.md", ".gitattributes"],
    )
    from mflux.models.z_image import ZImageTurbo

    model = ZImageTurbo(model_path=weights)
    result = model.generate_image(
        prompt=job["prompt"], seed=job["seed"], width=job["width"],
        height=job["height"], num_inference_steps=job["steps"],
    )
    result.image.save("result.png")


def video(job):
    wan = BASE / "wan"
    sys.path.insert(0, str(wan))
    from wan import utils

    spec = utils.configs["t2v-1.3B"]
    weights = snapshot_download(
        VIDEO_REPO,
        revision="37ec512624d61f7aa208f7ea8140a131f93afc9a",
        allow_patterns=[spec.repo_dit, spec.repo_t5, spec.repo_vae, spec.repo_tokenizer],
    )
    # Keep the upstream CLI on precisely the snapshot selected above.
    utils._hf_download = lambda repo_id, filename: str(Path(weights) / filename)
    sys.argv = [
        "txt2video.py", "--output", "result.mp4", "--size", f'{job["width"]}x{job["height"]}',
        "--steps", str(job["steps"]), "--frames", str(job["frames"]),
        "--seed", str(job["seed"]), "--", job["prompt"],
    ]
    runpy.run_path(str(wan / "txt2video.py"), run_name="__main__")
    info = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,nb_frames", "-of", "json", "result.mp4",
    ])
    stream = json.loads(info)["streams"][0]
    if any(int(stream[k]) != job[k] for k in ("width", "height")) or int(stream["nb_frames"]) != job["frames"]:
        raise ValueError("Incomplete video")


if __name__ == "__main__":
    job = json.loads(Path("request.json").read_text(encoding="utf-8"))
    {"image": image, "video": video}[job["kind"]](job)
