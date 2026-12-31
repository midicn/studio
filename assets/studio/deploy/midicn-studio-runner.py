#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MIDICN Studio Runner — drive a local ComfyUI engine from studio.midicn.com.

The website is a static site: a browser cannot start local programs or run a
diffusion model. This small, dependency-free Python service runs on
127.0.0.1:7790, talks to your local ComfyUI at 127.0.0.1:8188, and exposes a
CORS-enabled JSON API that the Studio workbench calls directly.

Endpoints
---------
GET  /health                    service + ComfyUI status + model catalog
GET  /v1/engines                same engine/model manifest
POST /v1/generate               queue a music or video generation job
GET  /v1/jobs                   recent jobs (newest first)
GET  /v1/jobs/<job_id>          job status, stage, outputs (with SHA-256)
GET  /files/<job_id>/<name>     download a generated file (supports Range)

Requirements: Python 3.9+ and a local ComfyUI with the model weights from the
deploy guide. No third-party Python packages are used. Nothing is uploaded to
the internet; generated files stay in your output folder.

Quick start:
    python midicn-studio-runner.py
    python midicn-studio-runner.py --check
    python midicn-studio-runner.py --comfy http://127.0.0.1:8188 --port 7790
"""
from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import queue
import re
import secrets
import shutil
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = "1.0.0"
SCHEMA = "midicn.studio.runner/v1"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 7790
DEFAULT_COMFY = "http://127.0.0.1:8188"
DEFAULT_STUDIO_URL = "https://studio.midicn.com/workbench/"
MAX_BODY_BYTES = 2 * 1024 * 1024

MODEL_CATALOG = [
    {
        "slug": "ace-step-1-5-xl-turbo",
        "name": "ACE-Step 1.5 XL Turbo",
        "kind": "music",
        "license": "MIT License",
        "supports_lyrics": True,
        "supports_meta": True,
        "duration_default": 48,
        "duration_min": 10,
        "duration_max": 240,
        "note": "人声 / 歌曲与纯音乐；8 步快速采样，支持 BPM、调性、语言与结构化歌词。",
    },
    {
        "slug": "minimax-music-3",
        "name": "MiniMax Music 3",
        "kind": "music",
        "license": "MiniMax-Music3 Community License",
        "supports_lyrics": True,
        "supports_meta": False,
        "duration_default": 48,
        "duration_min": 10,
        "duration_max": 240,
        "note": "人声 / 歌曲与纯音乐；batch-01 多个主题的公开首选。",
    },
    {
        "slug": "ace-music-v1-flash",
        "name": "ACE Music V1 Flash INT8",
        "kind": "music",
        "license": "ACE Music v1 Flash Community License",
        "supports_lyrics": True,
        "supports_meta": False,
        "duration_default": 48,
        "duration_min": 10,
        "duration_max": 240,
        "note": "人声 / 歌曲与纯音乐；batch-01 中该模型产物处于 pending_review，自行生成的作品请先人工试听复核。",
    },
    {
        "slug": "stable-audio-3-medium-base",
        "name": "Stable Audio 3 Medium Base",
        "kind": "music",
        "license": "Stability AI Community License",
        "supports_lyrics": False,
        "supports_meta": False,
        "duration_default": 48,
        "duration_min": 10,
        "duration_max": 240,
        "note": "仅器乐（忽略歌词）；适合氛围、配乐与 BGM。",
    },
    {
        "slug": "ltx-2-5-22b-distilled",
        "name": "LTX-2.5 22B Distilled NVFP4 · 视频镜头（Z-Image Turbo 关键帧 → 图生视频）",
        "kind": "video",
        "license": "请核对 LTX-2.5 与 Z-Image Turbo 的许可原文",
        "supports_lyrics": False,
        "supports_meta": False,
        "duration_default": 4,
        "duration_min": 2,
        "duration_max": 6,
        "sizes": ["1280x704", "704x1280"],
        "note": "先由 Z-Image Turbo 生成关键帧，再由 LTX-2.5 22B Distilled NVFP4 生成镜头；4 秒约 97 帧 @ 24 fps。",
    },
]
MODEL_BY_SLUG = {m["slug"]: m for m in MODEL_CATALOG}

# Kept as plain strings so the workflow matches the proven batch-01 pipeline.
LTX_SIG1 = "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"
LTX_SIG2 = "0.85, 0.7250, 0.4219, 0.0"


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def safe_prefix(value: str) -> str:
    bad = '<>:"|?*\\'
    cleaned = "".join("_" if c in bad else c for c in str(value or ""))
    cleaned = re.sub(r"\s+", "_", cleaned)
    return cleaned.strip(" /. ") or "midicn-studio"


def safe_filename(value: str) -> str:
    name = Path(str(value or "output")).name
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(". ")
    return name or "output"


def _float(payload: dict, key: str, default: float, lo: float, hi: float) -> float:
    try:
        value = float(payload.get(key, default))
    except (TypeError, ValueError):
        value = float(default)
    if value != value:  # NaN
        value = float(default)
    return max(lo, min(hi, value))


def _int(payload: dict, key: str, default: int, lo: int, hi: int) -> int:
    try:
        value = int(payload.get(key, default))
    except (TypeError, ValueError):
        value = int(default)
    return max(lo, min(hi, value))


def resolve_version_seed(payload: dict, default_max: int = 2147483000) -> int:
    raw = payload.get("seed")
    if raw in (None, "", "random"):
        return secrets.randbelow(default_max) + 1
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return secrets.randbelow(default_max) + 1
    if value < 0:
        value = abs(value)
    return value % default_max + 1 if value == 0 else value


# ---------------------------------------------------------------------------
# ComfyUI workflow builders (mirrors batch-01 proven graphs, full model names)
# ---------------------------------------------------------------------------
def build_music_workflow(model_slug: str, payload: dict, job_id: str) -> tuple[dict, dict]:
    """Return (workflow, sent_params) for one of the four local music models."""
    model = MODEL_BY_SLUG.get(model_slug)
    if not model or model["kind"] != "music":
        raise ValueError("未知配乐模型：" + str(model_slug))
    prompt = str(payload.get("prompt") or "").strip()
    lyrics = str(payload.get("lyrics") or "").strip()
    if not prompt:
        raise ValueError("请填写配乐风格/画面描述（prompt）。")
    duration = _float(payload, "duration_s", model["duration_default"], model["duration_min"], model["duration_max"])
    duration = round(duration, 2)
    seed = resolve_version_seed(payload)
    prefix = safe_prefix("midicn_studio/%s/music_%s" % (job_id, model_slug))
    bpm = _int(payload, "bpm", 96, 30, 260)
    keyscale = str(payload.get("keyscale") or "G major").strip()[:40]
    language = str(payload.get("language") or "zh").strip()[:16]
    sent = {"model_slug": model_slug, "model_name": model["name"], "prompt": prompt,
            "duration_s": duration, "seed": seed, "bpm": bpm, "keyscale": keyscale, "language": language}

    if model_slug == "ace-step-1-5-xl-turbo":
        wf = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "acestep_v1.5_xl_turbo_bf16.safetensors", "weight_dtype": "default"}},
            "2": {"class_type": "DualCLIPLoader", "inputs": {"clip_name1": "qwen_0.6b_ace15.safetensors", "clip_name2": "qwen_4b_ace15.safetensors", "type": "ace", "device": "default"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": "ace_1.5_vae.safetensors"}},
            "4": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["1", 0], "shift": 3.0, "sampling": "flow"}},
            "5": {"class_type": "TextEncodeAceStepAudio1.5", "inputs": {
                "clip": ["2", 0], "tags": prompt, "lyrics": lyrics, "seed": seed, "bpm": bpm,
                "duration": duration, "timesignature": "4", "language": language, "keyscale": keyscale,
                "generate_audio_codes": True, "cfg_scale": 2.0, "temperature": 0.85, "top_p": 0.9,
                "top_k": 0, "min_p": 0.0}},
            "6": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["5", 0]}},
            "7": {"class_type": "EmptyAceStep1.5LatentAudio", "inputs": {"seconds": duration, "batch_size": 1}},
            "8": {"class_type": "KSampler", "inputs": {
                "model": ["4", 0], "seed": seed, "steps": 8, "cfg": 1.0, "sampler_name": "euler",
                "scheduler": "simple", "positive": ["5", 0], "negative": ["6", 0],
                "latent_image": ["7", 0], "denoise": 1.0}},
            "9": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["8", 0], "vae": ["3", 0]}},
            "10": {"class_type": "SaveAudioAdvanced", "inputs": {"audio": ["9", 0], "filename_prefix": prefix, "format": "flac"}},
        }
        sent["lyrics_chars"] = len(lyrics)
        return wf, sent

    if model_slug == "minimax-music-3":
        wf = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "minimax_music3_dit_int8_convrot.safetensors", "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "minimax_music3_text_encoder_pruned_int8_convrot.safetensors", "type": "minimax", "device": "default"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_music3_dav.safetensors"}},
            "4": {"class_type": "MiniMaxMusic3TextEncode", "inputs": {
                "clip": ["2", 0], "caption": prompt, "lyrics": lyrics, "seed": seed,
                "max_duration": duration, "cfg_scale": 1.7, "top_k": 50}},
            "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}},
            "6": {"class_type": "EmptyMiniMaxMusic3LatentAudio", "inputs": {"seconds": duration, "batch_size": 1}},
            "7": {"class_type": "KSampler", "inputs": {
                "model": ["1", 0], "seed": seed, "steps": 30, "cfg": 1.7, "sampler_name": "euler",
                "scheduler": "simple", "positive": ["4", 0], "negative": ["5", 0],
                "latent_image": ["6", 0], "denoise": 1.0}},
            "8": {"class_type": "VAEDecodeAudioTiled", "inputs": {"samples": ["7", 0], "vae": ["3", 0], "tile_size": 1536, "overlap": 64}},
            "9": {"class_type": "SaveAudioAdvanced", "inputs": {"audio": ["8", 0], "filename_prefix": prefix, "format": "flac"}},
        }
        return wf, sent

    if model_slug == "ace-music-v1-flash":
        wf = {
            "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "ace_music_v1_flash_int8_convrot.safetensors"}},
            "2": {"class_type": "TextEncodeAceMusicFlash", "inputs": {
                "clip": ["1", 1], "caption": prompt, "lyrics": lyrics, "duration": duration, "seed": seed,
                "use_abc": False, "abc": "", "plan_mode": "use supplied plan",
                "music_temperature": 1.0, "music_top_k": 100, "music_top_p": 0.95,
                "music_repetition_penalty": 1.2}},
            "3": {"class_type": "EmptyAceMusicFlashLatentAudio", "inputs": {"seconds": duration, "batch_size": 1}},
            "4": {"class_type": "SampleAceMusicFlash", "inputs": {"model": ["1", 0], "conditioning": ["2", 0], "seed": seed, "sampler": "ab3", "steps": 15}},
            "5": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["4", 0], "vae": ["1", 2]}},
            "6": {"class_type": "SaveAudioAdvanced", "inputs": {"audio": ["5", 0], "filename_prefix": prefix, "format": "flac"}},
        }
        return wf, sent

    if model_slug == "stable-audio-3-medium-base":
        sent.pop("bpm", None); sent.pop("keyscale", None); sent.pop("language", None)
        wf = {
            "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "stable_audio_3_medium_base.safetensors"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "t5gemma_b_b_ul2.safetensors", "type": "stable_audio", "device": "default"}},
            "3": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["2", 0]}},
            "5": {"class_type": "EmptyLatentAudio", "inputs": {"seconds": duration, "batch_size": 1}},
            "6": {"class_type": "KSampler", "inputs": {
                "model": ["1", 0], "seed": seed, "steps": 50, "cfg": 7.0, "sampler_name": "lcm",
                "scheduler": "simple", "positive": ["3", 0], "negative": ["4", 0],
                "latent_image": ["5", 0], "denoise": 1.0}},
            "7": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["6", 0], "vae": ["1", 2]}},
            "8": {"class_type": "SaveAudioAdvanced", "inputs": {"audio": ["7", 0], "filename_prefix": prefix, "format": "flac"}},
        }
        sent["instrumental_only"] = True
        return wf, sent

    raise ValueError("unhandled music model: " + model_slug)


def build_zimage_workflow(prompt: str, negative: str, seed: int, prefix: str, width: int, height: int) -> dict:
    """Z-Image Turbo keyframe graph (8 steps, NVFP4)."""
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_nvfp4.safetensors", "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b_fp4_mixed.safetensors", "type": "lumina2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": prompt}},
        "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}},
        "6": {"class_type": "EmptySD3LatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "7": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["1", 0], "shift": 3.0}},
        "8": {"class_type": "KSampler", "inputs": {
            "model": ["7", 0], "seed": seed, "steps": 8, "cfg": 1.0, "sampler_name": "res_multistep",
            "scheduler": "simple", "denoise": 1.0, "positive": ["4", 0], "negative": ["5", 0],
            "latent_image": ["6", 0]}},
        "9": {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": ["3", 0]}},
        "10": {"class_type": "SaveImage", "inputs": {"images": ["9", 0], "filename_prefix": prefix}},
    }


def build_ltx_i2v_workflow(prompt: str, negative: str, seed: int, input_image: str, prefix: str,
                            width: int, height: int, frames: int = 97, fps: int = 24) -> dict:
    """LTX-2.5 22B distilled NVFP4 two-stage image-to-video graph."""
    half_w, half_h = width // 2, height // 2
    wf: dict[str, dict] = {}

    def add(class_type: str, inputs: dict) -> str:
        node_id = str(len(wf) + 1)
        wf[node_id] = {"class_type": class_type, "inputs": inputs}
        return node_id

    unet = add("UNETLoader", {"unet_name": "ltx-2.5-22b-distilled-transformer-nvfp4.safetensors", "weight_dtype": "default"})
    clip = add("CLIPLoader", {"clip_name": "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", "type": "ltxv", "device": "default"})
    vae = add("VAELoader", {"vae_name": "ltx-2.5-video-vae-bf16.safetensors"})
    avae = add("VAELoader", {"vae_name": "ltx-2.5-audio-vae-bf16.safetensors"})
    ups = add("LatentUpscaleModelLoader", {"model_name": "ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"})
    pos = add("CLIPTextEncode", {"text": prompt, "clip": [clip, 0]})
    neg = add("CLIPTextEncode", {"text": negative, "clip": [clip, 0]})
    cond = add("LTXVConditioning", {"positive": [pos, 0], "negative": [neg, 0], "frame_rate": float(fps)})
    empty = add("EmptyLTXVLatentVideo", {"width": half_w, "height": half_h, "length": frames, "batch_size": 1})
    load_img = add("LoadImage", {"image": input_image})
    scaled = add("ImageScale", {"image": [load_img, 0], "upscale_method": "lanczos", "width": width, "height": height, "crop": "center"})
    prep = add("LTXVPreprocess", {"image": [scaled, 0], "img_compression": 18})
    inp1 = add("LTXVImgToVideoInplace", {"vae": [vae, 0], "image": [prep, 0], "latent": [empty, 0], "strength": 0.7, "bypass": False})
    alat = add("LTXVEmptyLatentAudio", {"frames_number": frames, "frame_rate": float(fps), "batch_size": 1, "audio_vae": [avae, 0]})
    av = add("LTXVConcatAVLatent", {"video_latent": [inp1, 0], "audio_latent": [alat, 0]})
    n1 = add("RandomNoise", {"noise_seed": seed})
    s1 = add("KSamplerSelect", {"sampler_name": "euler_ancestral"})
    sg1 = add("ManualSigmas", {"sigmas": LTX_SIG1})
    g1 = add("LTXVDualCFGGuider", {"model": [unet, 0], "positive": [cond, 0], "negative": [cond, 1], "video_cfg": 1.0, "audio_cfg": 1.0})
    st1 = add("SamplerCustomAdvanced", {"noise": [n1, 0], "guider": [g1, 0], "sampler": [s1, 0], "sigmas": [sg1, 0], "latent_image": [av, 0]})
    sep1 = add("LTXVSeparateAVLatent", {"av_latent": [st1, 0]})
    up = add("LTXVLatentUpsampler", {"samples": [sep1, 0], "upscale_model": [ups, 0], "vae": [vae, 0]})
    inp2 = add("LTXVImgToVideoInplace", {"vae": [vae, 0], "image": [prep, 0], "latent": [up, 0], "strength": 1.0, "bypass": False})
    av2 = add("LTXVConcatAVLatent", {"video_latent": [inp2, 0], "audio_latent": [sep1, 1]})
    n2 = add("RandomNoise", {"noise_seed": seed + 1})
    s2 = add("KSamplerSelect", {"sampler_name": "euler_ancestral"})
    sg2 = add("ManualSigmas", {"sigmas": LTX_SIG2})
    g2 = add("LTXVDualCFGGuider", {"model": [unet, 0], "positive": [cond, 0], "negative": [cond, 1], "video_cfg": 1.0, "audio_cfg": 1.0})
    st2 = add("SamplerCustomAdvanced", {"noise": [n2, 0], "guider": [g2, 0], "sampler": [s2, 0], "sigmas": [sg2, 0], "latent_image": [av2, 0]})
    sep2 = add("LTXVSeparateAVLatent", {"av_latent": [st2, 0]})
    dec = add("VAEDecodeTiled", {"samples": [sep2, 0], "vae": [vae, 0], "tile_size": 512, "overlap": 64, "temporal_size": 64, "temporal_overlap": 16})
    adec = add("LTXVAudioVAEDecode", {"samples": [sep2, 1], "audio_vae": [avae, 0]})
    vid = add("CreateVideo", {"images": [dec, 0], "audio": [adec, 0], "fps": float(fps)})
    add("SaveVideo", {"video": [vid, 0], "filename_prefix": prefix, "format": "auto", "codec": "auto"})
    return wf


# ---------------------------------------------------------------------------
# ComfyUI HTTP client (stdlib only)
# ---------------------------------------------------------------------------
class ComfyError(RuntimeError):
    pass


class ComfyClient:
    def __init__(self, base_url: str):
        self.base_url = (base_url or DEFAULT_COMFY).rstrip("/")

    def _request(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None,
                 timeout: float = 8.0) -> bytes:
        url = self.base_url + path
        req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read(4096)
            text = raw.decode("utf-8", "replace")
            raise ComfyError("ComfyUI HTTP %s: %s" % (exc.code, format_comfy_error(text))) from None
        except urllib.error.URLError as exc:
            raise ComfyError("无法连接 ComfyUI（%s）：%s" % (self.base_url, getattr(exc, "reason", exc))) from None
        except TimeoutError:
            raise ComfyError("ComfyUI 响应超时（%s）" % self.base_url) from None

    def _json(self, method: str, path: str, payload: dict | None = None, timeout: float = 8.0):
        body = None
        headers = {}
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        raw = self._request(method, path, body=body, headers=headers, timeout=timeout)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ComfyError("ComfyUI 返回了非 JSON 响应：" + raw[:200].decode("utf-8", "replace"))

    def system_stats(self, timeout: float = 3.0) -> dict:
        return self._json("GET", "/system_stats", timeout=timeout)

    def submit(self, workflow: dict, client_id: str = "midicn-studio-runner") -> str:
        res = self._json("POST", "/prompt", {"prompt": workflow, "client_id": client_id}, timeout=20.0)
        if res.get("node_errors"):
            raise ComfyError("ComfyUI 工作流校验失败：" + format_node_errors(res))
        prompt_id = res.get("prompt_id")
        if not prompt_id:
            raise ComfyError("ComfyUI 未返回 prompt_id：" + format_comfy_error(json.dumps(res, ensure_ascii=False)))
        return str(prompt_id)

    def history(self, prompt_id: str) -> dict:
        data = self._json("GET", "/history/" + urllib.parse.quote(prompt_id), timeout=10.0)
        return data if isinstance(data, dict) else {}

    def queue_state(self) -> dict:
        try:
            data = self._json("GET", "/queue", timeout=3.0)
            return {"running": len(data.get("queue_running") or []), "pending": len(data.get("queue_pending") or [])}
        except Exception:
            return {}

    def view(self, filename: str, subfolder: str = "", type_: str = "output") -> bytes:
        query = urllib.parse.urlencode({"filename": filename, "subfolder": subfolder or "", "type": type_ or "output"})
        return self._request("GET", "/view?" + query, timeout=60.0)

    def upload_image(self, filename: str, data: bytes, content_type: str = "image/png") -> str:
        boundary = "----MidicnStudio" + secrets.token_hex(12)
        parts = []
        def field(name: str, value: str) -> None:
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (boundary, name, value)).encode("utf-8"))
        field("overwrite", "true")
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"image\"; filename=\"%s\"\r\nContent-Type: %s\r\n\r\n" % (
            boundary, safe_filename(filename), content_type)).encode("utf-8"))
        parts.append(data)
        parts.append(("\r\n--%s--\r\n" % boundary).encode("utf-8"))
        body = b"".join(parts)
        raw = self._request("POST", "/upload/image", body=body,
                            headers={"Content-Type": "multipart/form-data; boundary=" + boundary}, timeout=30.0)
        res = json.loads(raw.decode("utf-8"))
        name = res.get("name") or filename
        sub = res.get("subfolder") or ""
        return (sub.rstrip("/") + "/" + name) if sub else name


def format_comfy_error(text: str) -> str:
    try:
        data = json.loads(text)
    except Exception:
        return text[:800]
    if not isinstance(data, dict):
        return text[:800]
    parts = []
    err = data.get("error")
    if isinstance(err, dict):
        parts.append(str(err.get("message") or err.get("type") or ""))
        if err.get("details"):
            parts.append(str(err["details"])[:400])
    elif err:
        parts.append(str(err))
    if data.get("node_errors"):
        parts.append(format_node_errors(data))
    return "；".join([p for p in parts if p])[:1200] or text[:800]


def format_node_errors(res: dict) -> str:
    bits = []
    node_errors = res.get("node_errors") or {}
    if isinstance(node_errors, dict):
        for node_id, info in list(node_errors.items())[:4]:
            if not isinstance(info, dict):
                bits.append("node %s: %s" % (node_id, str(info)[:160]))
                continue
            cls = info.get("class_type") or "node"
            errs = info.get("errors") or []
            msgs = []
            for e in errs[:2]:
                if isinstance(e, dict):
                    msgs.append(str(e.get("message") or e.get("details") or e.get("type") or "")[:180])
                else:
                    msgs.append(str(e)[:180])
            bits.append("%s(%s): %s" % (cls, node_id, "; ".join(m for m in msgs if m) or "invalid inputs"))
    return "；".join(bits)[:1500] or json.dumps(res, ensure_ascii=False)[:1200]


def comfy_snapshot(client: ComfyClient) -> dict:
    snapshot = {"url": client.base_url, "ok": False, "error": "", "version": "", "devices": []}
    try:
        stats = client.system_stats(timeout=2.5)
        snapshot["ok"] = True
        snapshot["version"] = str((stats.get("system") or {}).get("comfyui_version") or "")
        for dev in stats.get("devices") or []:
            if not isinstance(dev, dict):
                continue
            snapshot["devices"].append({
                "name": str(dev.get("name") or "").strip(),
                "type": str(dev.get("type") or ""),
                "vram_total": int(dev.get("vram_total") or 0),
                "vram_free": int(dev.get("vram_free") or 0),
            })
    except Exception as exc:  # noqa: BLE001 - report any connection issue to the UI
        snapshot["error"] = str(exc)[:500]
    return snapshot


# ---------------------------------------------------------------------------
# Job store + worker
# ---------------------------------------------------------------------------
class RunnerState:
    def __init__(self, out_dir: Path, comfy: ComfyClient, comfy_output: Path | None = None):
        self.out_dir = Path(out_dir).expanduser().resolve()
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.jobs_dir = self.out_dir / "_jobs"
        self.jobs_dir.mkdir(parents=True, exist_ok=True)
        self.comfy = comfy
        self.comfy_output = Path(comfy_output).expanduser() if comfy_output else None
        self.lock = threading.RLock()
        self.jobs: dict[str, dict] = {}
        self.queue: "queue.Queue[str]" = queue.Queue()
        self._health_cache: tuple[float, dict] | None = None
        self._load_jobs()
        self.worker = threading.Thread(target=self._worker_loop, name="midicn-studio-worker", daemon=True)
        self.worker.start()

    # -- persistence -------------------------------------------------------
    def _load_jobs(self) -> None:
        loaded = []
        for path in sorted(self.jobs_dir.glob("*.json")):
            try:
                job = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(job, dict) or not job.get("id"):
                    continue
                if job.get("status") in ("queued", "running"):
                    job["status"] = "error"
                    job["stage"] = "error"
                    job["message"] = "Runner 重启，未完成的任务已中断；请重新提交。"
                    job["error"] = job.get("error") or "runner restarted before completion"
                    job["finished_at"] = now_iso()
                loaded.append(job)
            except Exception:
                continue
        with self.lock:
            for job in sorted(loaded, key=lambda x: x.get("created_at", "")):
                self.jobs[job["id"]] = job

    def _save_job(self, job: dict) -> None:
        path = self.jobs_dir / (job["id"] + ".json")
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(job, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, path)

    def update_job(self, job_id: str, **changes) -> dict:
        with self.lock:
            job = self.jobs[job_id]
            job.update(changes)
            job["updated_at"] = now_iso()
            if job.get("started_at"):
                try:
                    started = datetime.fromisoformat(job["started_at"])
                    job["elapsed_s"] = round((datetime.now(timezone.utc).astimezone() - started).total_seconds(), 1)
                except Exception:
                    pass
            self._save_job(job)
            return dict(job)

    def health(self, force: bool = False) -> dict:
        with self.lock:
            cached = self._health_cache
            if not force and cached and (time.time() - cached[0] < 2.5):
                payload = dict(cached[1])
                payload["queue"] = self._queue_counts()
                return payload
        snapshot = comfy_snapshot(self.comfy)
        payload = {
            "ok": True,
            "service": "midicn-studio-runner",
            "schema": SCHEMA,
            "version": VERSION,
            "time": now_iso(),
            "comfyui": snapshot,
            "models": MODEL_CATALOG,
            "out_dir": str(self.out_dir),
            "queue": self._queue_counts(),
        }
        with self.lock:
            self._health_cache = (time.time(), payload)
        return payload

    def _queue_counts(self) -> dict:
        with self.lock:
            values = list(self.jobs.values())
        return {"pending": sum(1 for j in values if j.get("status") == "queued"),
                "running": sum(1 for j in values if j.get("status") == "running")}

    def list_jobs(self, limit: int = 20) -> list[dict]:
        with self.lock:
            values = sorted(self.jobs.values(), key=lambda x: x.get("created_at", ""), reverse=True)
        return [dict(j) for j in values[:limit]]

    def get_job(self, job_id: str) -> dict | None:
        with self.lock:
            job = self.jobs.get(job_id)
            return dict(job) if job else None

    # -- submit ------------------------------------------------------------
    def submit(self, payload: dict) -> dict:
        kind = str(payload.get("kind") or "music").strip().lower()
        if kind not in ("music", "video"):
            raise ValueError("kind 只支持 music 或 video。")
        model_slug = str(payload.get("model") or "").strip()
        model = MODEL_BY_SLUG.get(model_slug)
        if not model or model["kind"] != kind:
            raise ValueError("未知或类型不匹配的模型：" + (model_slug or "（空）"))
        prompt = str(payload.get("prompt") or "").strip()
        if not prompt:
            raise ValueError("请填写创作描述（prompt）。")
        if len(prompt) > 6000:
            raise ValueError("prompt 过长（最多 6000 字符）。")
        lyrics = str(payload.get("lyrics") or "")
        if len(lyrics) > 16000:
            raise ValueError("lyrics 过长（最多 16000 字符）。")
        job_id = time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)
        base = {
            "schema": SCHEMA,
            "id": job_id,
            "kind": kind,
            "model": model_slug,
            "model_name": model["name"],
            "status": "queued",
            "stage": "queued",
            "message": "已进入队列，等待本地引擎空闲…",
            "progress": 0.02,
            "error": "",
            "created_at": now_iso(),
            "updated_at": now_iso(),
            "started_at": None,
            "finished_at": None,
            "elapsed_s": 0.0,
            "outputs": [],
            "runner_version": VERSION,
        }
        if kind == "music":
            base["params"] = {
                "prompt": prompt, "lyrics": lyrics,
                "duration_s": _float(payload, "duration_s", model["duration_default"], model["duration_min"], model["duration_max"]),
                "seed": resolve_version_seed(payload),
                "bpm": _int(payload, "bpm", 96, 30, 260),
                "keyscale": str(payload.get("keyscale") or "G major")[:40],
                "language": str(payload.get("language") or "zh")[:16],
            }
        else:
            size = str(payload.get("size") or "1280x704").strip().lower().replace("×", "x")
            if size not in ("1280x704", "704x1280"):
                raise ValueError("视频尺寸仅支持 1280x704 或 704x1280。")
            width, height = (int(v) for v in size.split("x"))
            duration = _float(payload, "duration_s", 4.0, 2.0, 6.0)
            fps = 24
            # LTX requires 8n+1 frames; round up to the next valid length.
            raw_frames = max(17, int(round(duration * fps)))
            frames = ((raw_frames - 1 + 7) // 8) * 8 + 1
            base["params"] = {
                "prompt": prompt,
                "translation_zh": str(payload.get("prompt_zh") or "")[:200],
                "seed": resolve_version_seed(payload),
                "size": size, "width": width, "height": height,
                "duration_s": round(duration, 2), "fps": fps, "frames": frames,
                "negative": str(payload.get("negative") or "blurry, low resolution, jitter, flicker, morphing, text, watermark, subtitles, cartoon, oversaturated")[:1000],
            }
        with self.lock:
            self.jobs[job_id] = base
            self._save_job(base)
        self.queue.put(job_id)
        return dict(base)

    # -- worker ------------------------------------------------------------
    def _worker_loop(self) -> None:
        while True:
            job_id = self.queue.get()
            try:
                job = self.get_job(job_id)
                if not job:
                    continue
                self.update_job(job_id, status="running", stage="starting", message="正在准备本地引擎…",
                                started_at=now_iso(), progress=0.05)
                self.out_dir.joinpath(job_id).mkdir(parents=True, exist_ok=True)
                if job["kind"] == "music":
                    self._run_music(job_id)
                else:
                    self._run_video(job_id)
                self.update_job(job_id, status="done", stage="done", message="生成完成，已保存到本地输出目录。",
                                progress=1.0, finished_at=now_iso())
            except Exception as exc:  # noqa: BLE001 - every failure becomes a job error for the UI
                msg = str(exc) or exc.__class__.__name__
                self.update_job(job_id, status="error", stage="error", message="生成失败：" + msg[:500],
                                error=msg[:2000], finished_at=now_iso())
            finally:
                self.queue.task_done()

    def _wait_for_history(self, job_id: str, prompt_id: str, stage_label: str, timeout: float) -> dict:
        started = time.time()
        last_queue = 0.0
        queue_note = ""
        while True:
            if time.time() - started > timeout:
                raise TimeoutError("%s超时（%d 秒，prompt_id=%s）" % (stage_label, int(timeout), prompt_id))
            hist = self.comfy.history(prompt_id)
            if prompt_id in hist:
                entry = hist[prompt_id]
                status = entry.get("status") or {}
                state = status.get("status_str")
                if state == "success":
                    return entry
                if state == "error":
                    detail = ""
                    for msg in status.get("messages") or []:
                        if isinstance(msg, (list, tuple)) and len(msg) > 1 and msg[0] == "execution_error":
                            info = msg[1] if isinstance(msg[1], dict) else {}
                            detail = "%s: %s" % (info.get("node_type", "node"), info.get("exception_message", ""))
                    raise ComfyError("%s失败：%s" % (stage_label, detail[:900] or json.dumps(status, ensure_ascii=False)[:900]))
                # Some builds report success with an empty status; accept outputs only if present.
                if entry.get("outputs") and not state:
                    return entry
            now = time.time()
            if now - last_queue > 5.0:
                last_queue = now
                q = self.comfy.queue_state()
                if q:
                    queue_note = " · ComfyUI 运行 %d / 排队 %d" % (q.get("running", 0), q.get("pending", 0))
            elapsed = int(time.time() - started)
            self.update_job(job_id, stage="rendering", message="%s（已用时 %d 秒%s）" % (stage_label, elapsed, queue_note))
            time.sleep(1.5)

    def _fetch_output_bytes(self, item: dict) -> bytes:
        filename = item.get("filename") or ""
        subfolder = item.get("subfolder") or ""
        type_ = item.get("type") or "output"
        try:
            return self.comfy.view(filename, subfolder, type_)
        except Exception as first_error:
            if self.comfy_output:
                candidate = self.comfy_output / subfolder / filename
                if candidate.is_file():
                    return candidate.read_bytes()
            raise first_error

    def _save_output(self, job_id: str, item: dict, kind: str, fallback_name: str,
                     extra: dict | None = None) -> dict:
        data = self._fetch_output_bytes(item)
        name = safe_filename(item.get("filename") or fallback_name)
        job_dir = self.out_dir / job_id
        target = job_dir / name
        if target.exists():
            target = job_dir / (target.stem + "-" + secrets.token_hex(2) + target.suffix)
        target.write_bytes(data)
        mime = guess_mime(target)
        record = {
            "kind": kind,
            "filename": target.name,
            "url": "/files/%s/%s" % (job_id, urllib.parse.quote(target.name)),
            "mime": mime,
            "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
        if extra:
            record.update(extra)
        return record

    def _run_music(self, job_id: str) -> None:
        job = self.get_job(job_id)
        if not job:
            raise RuntimeError("job disappeared")
        payload = dict(job.get("params") or {})
        wf, sent = build_music_workflow(job["model"], payload, job_id)
        self.update_job(job_id, stage="submitting", message="正在提交工作流到 ComfyUI（%s）…" % job["model_name"], progress=0.12)
        prompt_id = self.comfy.submit(wf)
        self.update_job(job_id, stage="rendering", message="%s 正在生成（已用时 0 秒）" % job["model_name"], prompt_id=prompt_id, progress=0.2)
        entry = self._wait_for_history(job_id, prompt_id, "音乐生成", 2400.0)
        outputs = []
        items = []
        for node_id, node_out in (entry.get("outputs") or {}).items():
            if not isinstance(node_out, dict):
                continue
            for key in ("audio", "images"):
                for item in node_out.get(key) or []:
                    if isinstance(item, dict) and item.get("filename"):
                        items.append((node_id, item))
        audio_items = [x for x in items if str(x[1].get("filename", "")).lower().endswith((".flac", ".wav", ".mp3", ".ogg", ".opus", ".m4a"))]
        chosen = (audio_items or items)[:1]
        if not chosen:
            raise ComfyError("ComfyUI 未返回音频输出：" + json.dumps(entry.get("outputs") or {}, ensure_ascii=False)[:800])
        self.update_job(job_id, stage="downloading", message="正在下载生成的音频并计算 SHA-256…", progress=0.9)
        for node_id, item in chosen:
            outputs.append(self._save_output(job_id, item, "audio", "score.flac", {"node_id": node_id}))
        self.update_job(job_id, outputs=outputs, sent=sent, prompt_id=prompt_id)
        self.out_dir.joinpath(job_id, "workflow.json").write_text(json.dumps(wf, ensure_ascii=False, indent=2), encoding="utf-8")

    def _run_video(self, job_id: str) -> None:
        job = self.get_job(job_id)
        if not job:
            raise RuntimeError("job disappeared")
        payload = dict(job.get("params") or {})
        seed = int(payload.get("seed") or 1)
        width = int(payload.get("width") or 1280)
        height = int(payload.get("height") or 704)
        frames = int(payload.get("frames") or 97)
        fps = int(payload.get("fps") or 24)
        prompt = str(payload.get("prompt") or "")
        negative = str(payload.get("negative") or "")
        kf_prefix = safe_prefix("midicn_studio/%s/keyframe" % job_id)
        self.update_job(job_id, stage="keyframe_submitting", message="正在生成关键帧（Z-Image Turbo，8 步）…", progress=0.08)
        kf_wf = build_zimage_workflow(prompt, negative, seed, kf_prefix, width, height)
        self.out_dir.joinpath(job_id, "workflow-keyframe.json").write_text(json.dumps(kf_wf, ensure_ascii=False, indent=2), encoding="utf-8")
        kf_pid = self.comfy.submit(kf_wf)
        self.update_job(job_id, keyframe_prompt_id=kf_pid)
        kf_entry = self._wait_for_history(job_id, kf_pid, "关键帧生成", 600.0)
        img_item = None
        for node_out in (kf_entry.get("outputs") or {}).values():
            if isinstance(node_out, dict):
                for item in node_out.get("images") or []:
                    if isinstance(item, dict) and item.get("filename"):
                        img_item = item
                        break
            if img_item:
                break
        if not img_item:
            raise ComfyError("关键帧工作流没有返回图像输出。")
        kf_record = self._save_output(job_id, img_item, "image", "keyframe.png", {"width": width, "height": height, "stage": "keyframe"})
        self.update_job(job_id, outputs=[kf_record], stage="keyframe_uploading", message="关键帧已生成，正在提交 LTX-2.5 视频工作流…", progress=0.3)
        kf_bytes = (self.out_dir / job_id / kf_record["filename"]).read_bytes()
        upload_name = self.comfy.upload_image("midicn_studio_%s_kf.png" % job_id, kf_bytes, "image/png")
        video_prefix = safe_prefix("midicn_studio/%s/shot" % job_id)
        video_wf = build_ltx_i2v_workflow(prompt, negative, seed + 7, upload_name, video_prefix,
                                            width, height, frames=frames, fps=fps)
        self.out_dir.joinpath(job_id, "workflow-video.json").write_text(json.dumps(video_wf, ensure_ascii=False, indent=2), encoding="utf-8")
        video_pid = self.comfy.submit(video_wf)
        self.update_job(job_id, video_prompt_id=video_pid, stage="rendering", message="LTX-2.5 22B Distilled 正在生成视频（已用时 0 秒）", progress=0.4)
        video_entry = self._wait_for_history(job_id, video_pid, "视频生成", 2400.0)
        video_item = None
        for node_out in (video_entry.get("outputs") or {}).values():
            if not isinstance(node_out, dict):
                continue
            for key in ("videos", "gifs", "images"):
                for item in node_out.get(key) or []:
                    if isinstance(item, dict) and str(item.get("filename", "")).lower().endswith((".mp4", ".webm", ".mov")):
                        video_item = item
        if not video_item:
            raise ComfyError("视频工作流没有返回视频输出。")
        self.update_job(job_id, stage="downloading", message="视频已生成，正在下载并计算 SHA-256…", progress=0.92)
        video_record = self._save_output(job_id, video_item, "video", "shot.mp4", {"width": width, "height": height, "fps": fps, "frames": frames})
        sent = {"model_slug": job["model"], "prompt": prompt, "seed": seed, "size": "%dx%d" % (width, height),
                "duration_s": payload.get("duration_s"), "frames": frames, "fps": fps,
                "keyframe_model": "Z-Image Turbo (z_image_turbo_nvfp4, 8 steps)",
                "video_model": "LTX-2.5 22B distilled NVFP4 (two-stage i2v)"}
        self.update_job(job_id, outputs=[kf_record, video_record], sent=sent)


# ---------------------------------------------------------------------------
# HTTP server
# ---------------------------------------------------------------------------
def guess_mime(path: Path) -> str:
    ext = path.suffix.lower()
    special = {".flac": "audio/flac", ".mp3": "audio/mpeg", ".wav": "audio/wav",
               ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
               ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm",
               ".mov": "video/quicktime"}
    return special.get(ext) or mimetypes.guess_type(str(path))[0] or "application/octet-stream"


def make_handler(state: RunnerState):
    job_id_re = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")

    class Handler(BaseHTTPRequestHandler):
        server_version = "MidicnStudioRunner/" + VERSION
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args) -> None:  # noqa: A003 - override stdlib logging
            sys.stdout.write("[runner] %s - %s\n" % (self.address_string(), fmt % args))
            sys.stdout.flush()

        def _cors(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS, HEAD")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Range, Access-Control-Request-Private-Network")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
            self.send_header("Vary", "Origin")

        def _send_json(self, obj: dict, status: int = 200) -> None:
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def _error(self, status: int, message: str) -> None:
            self._send_json({"ok": False, "error": message}, status)

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path == "/":
                self._send_json({"ok": True, "service": "midicn-studio-runner", "version": VERSION,
                                 "studio": DEFAULT_STUDIO_URL, "health": "/health", "generate": "POST /v1/generate"})
                return
            if path in ("/health", "/v1/engines"):
                force = "refresh=1" in (parsed.query or "")
                self._send_json(state.health(force=force))
                return
            if path == "/v1/jobs":
                self._send_json({"ok": True, "jobs": state.list_jobs(20)})
                return
            if path.startswith("/v1/jobs/"):
                job_id = path[len("/v1/jobs/"):]
                job = state.get_job(job_id)
                if not job:
                    self._error(404, "找不到任务：" + job_id)
                    return
                self._send_json(job)
                return
            if path.startswith("/files/"):
                self._serve_file(path)
                return
            self._error(404, "未知接口：" + path)

        do_HEAD = do_GET

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path != "/v1/generate":
                self._error(404, "未知接口：" + path)
                return
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self._error(400, "Content-Length 无效")
                return
            if length <= 0:
                self._error(400, "请求体为空")
                return
            if length > MAX_BODY_BYTES:
                self._error(413, "请求体过大（最多 2 MB）")
                return
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8"))
                if not isinstance(payload, dict):
                    raise ValueError("JSON 必须是对象")
            except Exception as exc:
                self._error(400, "JSON 解析失败：" + str(exc))
                return
            try:
                job = state.submit(payload)
            except ValueError as exc:
                self._error(400, str(exc))
                return
            except Exception as exc:  # noqa: BLE001
                self._error(500, "提交任务失败：" + str(exc))
                return
            self._send_json({"ok": True, "job": job}, 202)

        def _serve_file(self, path: str) -> None:
            rest = path[len("/files/"):]
            bits = rest.split("/", 1)
            if len(bits) != 2:
                self._error(404, "文件不存在")
                return
            job_id, filename = bits[0], urllib.parse.unquote(bits[1])
            if not job_id_re.match(job_id):
                self._error(400, "任务编号无效")
                return
            if "/" in filename or "\\" in filename or filename in ("", ".", ".."):
                self._error(400, "文件名无效")
                return
            file_path = (state.out_dir / job_id / filename).resolve()
            try:
                file_path.relative_to(state.out_dir.resolve())
            except ValueError:
                self._error(403, "拒绝访问")
                return
            if not file_path.is_file():
                self._error(404, "文件不存在：" + filename)
                return
            size = file_path.stat().st_size
            mime = guess_mime(file_path)
            start, end = 0, size - 1
            status = 200
            range_header = self.headers.get("Range")
            if range_header and range_header.startswith("bytes="):
                spec = range_header[6:].split(",", 1)[0].strip()
                a, _, b = spec.partition("-")
                try:
                    if a == "":
                        start = max(0, size - int(b))
                    else:
                        start = int(a)
                        if b:
                            end = min(size - 1, int(b))
                    if start > end or start >= size:
                        self.send_response(416)
                        self._cors()
                        self.send_header("Content-Range", "bytes */%d" % size)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    status = 206
                except ValueError:
                    start, end, status = 0, size - 1, 200
            length = end - start + 1
            self.send_response(status)
            self._cors()
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
            if status == 206:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.end_headers()
            if self.command == "HEAD":
                return
            try:
                with file_path.open("rb") as fh:
                    fh.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = fh.read(min(65536, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass

    return Handler


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def print_check(comfy_url: str, out_dir: Path) -> int:
    client = ComfyClient(comfy_url)
    snap = comfy_snapshot(client)
    print("MIDICN Studio Runner %s" % VERSION)
    print("输出目录：%s" % out_dir)
    print("ComfyUI：%s -> %s" % (comfy_url, "在线" if snap["ok"] else "未连接"))
    if snap.get("version"):
        print("ComfyUI 版本：%s" % snap["version"])
    for dev in snap.get("devices") or []:
        vram = dev.get("vram_total") or 0
        print("  GPU：%s%s" % (dev.get("name") or "device", (" · %.1f GB 显存" % (vram / 1073741824.0)) if vram else ""))
    if not snap["ok"]:
        print("  原因：%s" % snap["error"])
    print("可用模型（%d）：" % len(MODEL_CATALOG))
    for m in MODEL_CATALOG:
        print("  - [%s] %s（%s）" % ("配乐" if m["kind"] == "music" else "视频", m["name"], m["slug"]))
    if not snap["ok"]:
        print("\n提示：先启动 ComfyUI（默认 http://127.0.0.1:8188），再运行本 Runner。")
        return 1
    print("\n检查通过。现在运行 python midicn-studio-runner.py，然后打开 Studio 工作台。")
    return 0


def already_running(host: str, port: int) -> bool:
    try:
        url = "http://%s:%d/health" % ("127.0.0.1" if host in ("0.0.0.0", "::") else host, port)
        with urllib.request.urlopen(url, timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("service") == "midicn-studio-runner"
    except Exception:
        return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="MIDICN Studio Runner — 让 studio.midicn.com 工作台直接驱动本地 ComfyUI 生成音乐与视频素材。")
    parser.add_argument("--host", default=DEFAULT_HOST, help="监听地址（默认 127.0.0.1，仅本机可访问）")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="监听端口（默认 7790）")
    parser.add_argument("--comfy", default=os.environ.get("MIDICN_COMFY_URL", DEFAULT_COMFY), help="ComfyUI 地址（默认 http://127.0.0.1:8188）")
    parser.add_argument("--out", default=os.environ.get("MIDICN_STUDIO_OUT", str(Path.home() / "MIDICN-Studio-Output")),
                        help="生成文件保存目录（默认 ~/MIDICN-Studio-Output）")
    parser.add_argument("--comfy-output", default=os.environ.get("MIDICN_COMFY_OUTPUT", ""),
                        help="可选：ComfyUI 的 output 目录（/view 下载失败时作为后备）")
    parser.add_argument("--studio-url", default=DEFAULT_STUDIO_URL, help="--open 时打开的工作台地址")
    parser.add_argument("--open", action="store_true", help="启动后用默认浏览器打开 Studio 工作台")
    parser.add_argument("--check", action="store_true", help="只检查 ComfyUI 与模型目录，不启动服务")
    parser.add_argument("--version", action="version", version="midicn-studio-runner " + VERSION)
    args = parser.parse_args(argv)

    out_dir = Path(args.out).expanduser().resolve()
    if args.check:
        return print_check(args.comfy, out_dir)

    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("[warn] 你正在监听非回环地址 %s；Runner 没有鉴权，请只在可信局域网中这样做。" % args.host)
    if already_running(args.host, args.port):
        print("MIDICN Studio Runner 已在运行：http://127.0.0.1:%d （无需重复启动）" % args.port)
        if args.open:
            webbrowser.open(args.studio_url)
        return 0

    comfy = ComfyClient(args.comfy)
    state = RunnerState(out_dir, comfy, Path(args.comfy_output) if args.comfy_output else None)
    handler = make_handler(state)
    try:
        httpd = ThreadingHTTPServer((args.host, args.port), handler)
    except OSError as exc:
        print("无法监听 %s:%d：%s" % (args.host, args.port, exc))
        print("请先关闭占用该端口的程序，或用 --port 指定其他端口（并在 Studio 引擎面板里填入新地址）。")
        return 1
    httpd.daemon_threads = True

    snap = comfy_snapshot(comfy)
    print("=" * 62)
    print("  MIDICN Studio Runner %s" % VERSION)
    print("  Studio 工作台：%s" % args.studio_url)
    print("  Runner 接口  ：http://127.0.0.1:%d/health" % args.port)
    print("  ComfyUI      ：%s -> %s" % (args.comfy, "在线" if snap["ok"] else "未连接"))
    if snap["ok"]:
        for dev in snap.get("devices") or []:
            vram = dev.get("vram_total") or 0
            print("    GPU：%s%s" % (dev.get("name") or "device", (" · %.1f GB" % (vram / 1073741824.0)) if vram else ""))
    else:
        print("    （先启动 ComfyUI 再回到工作台点“重新检测”；Runner 会保持运行）")
        print("    原因：%s" % snap["error"])
    print("  输出目录     ：%s" % out_dir)
    print("  仅监听本机回环地址；关闭此窗口或按 Ctrl+C 停止。")
    print("=" * 62)
    sys.stdout.flush()
    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(args.studio_url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[runner] 已停止。")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
