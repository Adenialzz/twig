#!/usr/bin/env python3
"""Generate an MP3 with the Doubao Speech Synthesis 2.0 streaming API."""

import argparse
import base64
import json
import os
import sys
import tempfile
import uuid
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from dotenv import dotenv_values


ENDPOINT = "https://openspeech.bytedance.com/api/v3/tts/unidirectional"
RESOURCE_ID = "seed-tts-2.0"
DEFAULT_SPEAKER = "Vivi"

# System voices from the current Doubao TTS 2.0 voice table. ICL/voice-cloning
# entries are excluded because this script uses the seed-tts-2.0 resource.
SPEAKERS = {
    "Vivi": "zh_female_vv_uranus_bigtts",
    "小何": "zh_female_xiaohe_uranus_bigtts",
    "云舟": "zh_male_m191_uranus_bigtts",
    "小天": "zh_male_taocheng_uranus_bigtts",
    "刘飞": "zh_male_liufei_uranus_bigtts",
    "魅力苏菲": "zh_female_sophie_uranus_bigtts",
    "清新女声": "zh_female_qingxinnvsheng_uranus_bigtts",
    "知性灿灿": "zh_female_cancan_uranus_bigtts",
    "撒娇学妹": "zh_female_sajiaoxuemei_uranus_bigtts",
    "甜美小源": "zh_female_tianmeixiaoyuan_uranus_bigtts",
    "甜美桃子": "zh_female_tianmeitaozi_uranus_bigtts",
    "爽快思思": "zh_female_shuangkuaisisi_uranus_bigtts",
    "佩奇猪": "zh_female_peiqi_uranus_bigtts",
    "邻家女孩": "zh_female_linjianvhai_uranus_bigtts",
    "少年梓辛": "zh_male_shaonianzixin_uranus_bigtts",
    "猴哥": "zh_male_sunwukong_uranus_bigtts",
    "Tina老师": "zh_female_yingyujiaoxue_uranus_bigtts",
    "暖阳女声": "zh_female_kefunvsheng_uranus_bigtts",
    "儿童绘本": "zh_female_xiaoxue_uranus_bigtts",
    "大壹": "zh_male_dayi_uranus_bigtts",
    "黑猫侦探社咪仔": "zh_female_mizai_uranus_bigtts",
    "鸡汤女": "zh_female_jitangnv_uranus_bigtts",
    "魅力女友": "zh_female_meilinvyou_uranus_bigtts",
    "流畅女声": "zh_female_liuchangnv_uranus_bigtts",
    "儒雅逸辰": "zh_male_ruyayichen_uranus_bigtts",
    "Tim": "en_male_tim_uranus_bigtts",
    "Dacey": "en_female_dacey_uranus_bigtts",
    "Stokie": "en_female_stokie_uranus_bigtts",
    "温柔妈妈": "zh_female_wenroumama_uranus_bigtts",
    "解说小明": "zh_male_jieshuoxiaoming_uranus_bigtts",
    "TVB女声": "zh_female_tvbnv_uranus_bigtts",
    "译制片男": "zh_male_yizhipiannan_uranus_bigtts",
    "俏皮女声": "zh_female_qiaopinv_uranus_bigtts",
    "直率英子": "zh_female_zhishuaiyingzi_uranus_bigtts",
    "广告解说": "zh_male_guanggaojieshuo_uranus_bigtts",
    "少儿故事": "zh_female_shaoergushi_uranus_bigtts",
    "高冷御姐": "zh_female_gaolengyujie_uranus_bigtts",
    "傲娇霸总": "zh_male_aojiaobazong_uranus_bigtts",
    "懒音绵宝": "zh_male_lanyinmianbao_uranus_bigtts",
    "反卷青年": "zh_male_fanjuanqingnian_uranus_bigtts",
    "温柔淑女": "zh_female_wenroushunv_uranus_bigtts",
    "古风少御": "zh_female_gufengshaoyu_uranus_bigtts",
    "活力小哥": "zh_male_huolixiaoge_uranus_bigtts",
    "霸气青叔": "zh_male_baqiqingshu_uranus_bigtts",
    "悬疑解说": "zh_male_xuanyijieshuo_uranus_bigtts",
    "萌丫头": "zh_female_mengyatou_uranus_bigtts",
    "贴心女声": "zh_female_tiexinnvsheng_uranus_bigtts",
    "鸡汤妹妹": "zh_female_jitangmei_uranus_bigtts",
    "磁性解说男声": "zh_male_cixingjieshuonan_uranus_bigtts",
    "亮嗓萌仔": "zh_male_liangsangmengzai_uranus_bigtts",
    "开朗姐姐": "zh_female_kailangjiejie_uranus_bigtts",
    "高冷沉稳": "zh_male_gaolengchenwen_uranus_bigtts",
    "邻家男孩": "zh_male_linjiananhai_uranus_bigtts",
    "四郎": "zh_male_silang_uranus_bigtts",
    "儒雅青年": "zh_male_ruyaqingnian_uranus_bigtts",
    "擎苍": "zh_male_qingcang_uranus_bigtts",
    "熊二": "zh_male_xionger_uranus_bigtts",
    "樱桃丸子": "zh_female_yingtaowanzi_uranus_bigtts",
    "温暖阿虎": "zh_male_wennuanahu_uranus_bigtts",
    "奶气萌娃": "zh_male_naiqimengwa_uranus_bigtts",
}


def resolve_speaker(value):
    names = {name.casefold(): speaker_id for name, speaker_id in SPEAKERS.items()}
    names.update({f"{name} 2.0".casefold(): speaker_id for name, speaker_id in SPEAKERS.items()})
    return names.get(value.casefold(), value)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    text_source = parser.add_mutually_exclusive_group()
    text_source.add_argument("--text", help="Text to synthesize")
    text_source.add_argument("--input", type=Path, help="UTF-8 text file to synthesize")
    parser.add_argument("--speaker", default=DEFAULT_SPEAKER, help="Readable speaker name or Doubao TTS 2.0 speaker ID")
    parser.add_argument("--list-speakers", action="store_true", help="List mapped system voices and their IDs")
    parser.add_argument("--speech-rate", type=int, default=0, help="Speech rate from -50 to 100; 0 is default")
    parser.add_argument("--output", type=Path, default=Path("doubao-tts.mp3"), help="Output MP3 path")
    parser.add_argument("--env-file", type=Path, help="Credential dotenv file (defaults to repository .env)")
    args = parser.parse_args()
    if args.list_speakers:
        for name, speaker_id in SPEAKERS.items():
            print(f"{name}\t{speaker_id}")
        raise SystemExit(0)
    if (args.text is None) == (args.input is None):
        parser.error("provide exactly one of --text or --input")
    if not -50 <= args.speech_rate <= 100:
        parser.error("--speech-rate must be between -50 and 100")
    return args


def main():
    args = parse_args()
    text = args.text if args.text is not None else args.input.read_text(encoding="utf-8")
    if not text.strip():
        raise SystemExit("Input text is empty")

    repo_root = Path(__file__).resolve().parents[3]
    env_file = args.env_file or repo_root / ".env"
    api_key = os.environ.get("ARK_SPEECH_API_KEY") or dotenv_values(env_file).get("ARK_SPEECH_API_KEY")
    if not api_key:
        raise SystemExit(f"ARK_SPEECH_API_KEY is missing from environment and {env_file}")

    payload = {
        "user": {"uid": "narration-test"},
        "req_params": {
            "text": text,
            "speaker": resolve_speaker(args.speaker),
            "audio_params": {"format": "mp3", "sample_rate": 24000, "speech_rate": args.speech_rate},
        },
    }
    request = Request(
        ENDPOINT,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Api-Key": api_key,
            "X-Api-Resource-Id": RESOURCE_ID,
            "X-Api-Request-Id": str(uuid.uuid4()),
        },
        method="POST",
    )

    audio_chunks = []
    completed = False
    try:
        with urlopen(request, timeout=180) as response:
            for raw_line in response:
                if not raw_line.strip():
                    continue
                record = json.loads(raw_line)
                code = int(record.get("code", -1))
                if code == 0:
                    audio_chunks.append(base64.b64decode(record["data"], validate=True))
                elif code == 20000000:
                    completed = True
                else:
                    raise RuntimeError(f"Doubao synthesis failed (code {code}): {record.get('message', 'unknown error')}")
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise SystemExit(f"Doubao HTTP error {exc.code}: {detail}") from None
    except URLError as exc:
        raise SystemExit(f"Could not reach Doubao TTS: {exc.reason}") from None

    audio = b"".join(audio_chunks)
    if not completed or not audio:
        raise SystemExit("Doubao response ended without a successful completion record and non-empty audio")

    output = args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=output.parent, suffix=".mp3", delete=False) as temporary:
        temporary.write(audio)
        temp_path = Path(temporary.name)
    temp_path.replace(output)
    print(f"Saved {len(audio)} bytes to {output}")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, json.JSONDecodeError, RuntimeError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1) from None
