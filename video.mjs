import { access, mkdtemp, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from './review.mjs';

export function sceneDurations(count, duration = 30) {
  if (!Number.isInteger(count) || count < 1 || count > 10) throw new Error('영상 장면을 1~10개 선택해 주세요.');
  const frames = duration * 30;
  return Array.from({ length: count }, (_, i) => (Math.floor(frames * (i + 1) / count) - Math.floor(frames * i / count)) / 30);
}

// Original, synthesized soft arpeggio. No third-party recording is embedded.
export function musicWav(seconds = 30) {
  const rate = 22050;
  const samples = rate * seconds;
  const data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF', 0); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(samples * 2, 40);
  const chords = [[261.63, 329.63, 392], [220, 261.63, 329.63], [174.61, 220, 261.63], [196, 246.94, 293.66]];
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const beat = Math.floor(t / 0.5);
    const phase = t % 0.5;
    const chord = chords[Math.floor(beat / 8) % chords.length];
    const note = chord[beat % 3];
    const envelope = Math.min(phase / 0.04, 1) * Math.exp(-phase * 5);
    const fade = Math.max(0, Math.min(t, seconds - t, 1));
    const value = Math.sin(2 * Math.PI * note * t) * envelope * 0.12 + Math.sin(2 * Math.PI * chord[0] / 2 * t) * 0.035;
    data.writeInt16LE(Math.round(value * fade * 32767), 44 + i * 2);
  }
  return data;
}

async function fontFile() {
  for (const path of [process.env.FONT_FILE, '/System/Library/Fonts/AppleSDGothicNeo.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'].filter(Boolean)) {
    try { await access(path); return path; } catch { /* try next installed font */ }
  }
  throw new Error('한국어 자막 글꼴을 설치하고 FONT_FILE을 지정해 주세요.');
}

export async function renderVideo(project, directory) {
  const scenes = project.review?.scenes || [];
  const durations = sceneDurations(scenes.length);
  const temp = await mkdtemp(join(directory, 'render-'));
  try {
    const font = await fontFile();
    const clips = [];
    for (const [i, scene] of scenes.entries()) {
      const media = project.media.find(m => m.id === scene.mediaId && m.kind !== 'audio');
      if (!media) throw new Error('장면에 사용할 미디어를 찾을 수 없습니다.');
      const caption = join(temp, `caption-${i}.txt`);
      const chars = Array.from(scene.caption).slice(0, 30);
      await writeFile(caption, [chars.slice(0, 15).join(''), chars.slice(15).join('')].filter(Boolean).join('\n'));
      const clip = join(temp, `clip-${i}.mp4`);
      const motion = media.kind === 'image' ? ',zoompan=z=min(zoom+0.001\\,1.12):x=iw/2-iw/zoom/2:y=ih/2-ih/zoom/2:d=1:s=720x1280:fps=30' : '';
      const filter = `scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280${motion},setsar=1,fps=30,drawtext=fontfile='${font}':textfile='${caption}':expansion=none:fontsize=42:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=18:x=(w-tw)/2:y=h*0.76-th/2`;
      const loop = media.kind === 'image' ? ['-loop', '1'] : ['-stream_loop', '-1'];
      let source = join(directory, media.file);
      if (media.kind === 'image') {
        const still = join(temp, `still-${i}.jpg`);
        await run('ffmpeg', ['-v', 'error', '-y', '-i', source, '-frames:v', '1', still], { timeout: 60_000 });
        source = still;
      }
      await run('ffmpeg', ['-v', 'error', '-y', ...loop, '-i', source, '-t', String(durations[i]), '-vf', filter, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast', '-crf', '23', clip], { timeout: 180_000 });
      clips.push(`file 'clip-${i}.mp4'`);
    }
    await writeFile(join(temp, 'clips.txt'), clips.join('\n'));
    await writeFile(join(temp, 'music.wav'), musicWav());
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '1', '-i', join(temp, 'clips.txt'), '-i', join(temp, 'music.wav'), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-t', '30', '-movflags', '+faststart', join(temp, 'short.mp4')], { timeout: 180_000 });
    await rename(join(temp, 'short.mp4'), join(directory, 'short.mp4'));
  } finally { await rm(temp, { recursive: true, force: true }); }
}
