/*!
 * The glass shader is Dock Labs' (apps/bar/src/glass.hlsl), itself from Atrium Desktop
 * (native/core/render/shaders/glass.hlsl), ported to GLSL: one rounded rectangle, whose swells
 * grow around a point instead of along a dock.
 *
 * MIT License
 *
 * Copyright (c) 2026 wynter-yaxley and Atrium Desktop contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { ScreenArea, ScreenPoint } from '../shared/types.js'
import * as motion from './motion.js'

/** The pointer's drop, a press, a splash, the wave as it opens, and a drop that runs with the selection. */
const SWELLS = 5

/** Pieces of the pointer's last way that are left out of the picture, and how long (ms) a picture may take to get here. */
const HOLES = 8
const LATE = 200

/** How long (ms) Lume stays unseen for its glass, before the plain panel is shown. */
const PATIENCE = 150

const VERTEX = `#version 300 es
void main() {
  vec2 uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(uv * 2.0 - 1.0, 0, 1);
}`

// Windows' pointer is in the picture of the screen, and would show again under the
// real one. As in Dock Labs, what was behind it before stays where it is now.
const CLEAN = `#version 300 es
precision highp float;

uniform sampler2D Raw;
uniform vec4 Hole[${HOLES}]; // left, top, right, bottom
uniform float First;       // nothing was there before: the holes are filled from their sides
out vec4 color;

void main() {
  vec2 px = gl_FragCoord.xy;
  color = texelFetch(Raw, ivec2(px), 0);
  for (int i = 0; i < ${HOLES}; ++i) {
    vec4 h = Hole[i];
    if (any(lessThan(px, h.xy)) || any(greaterThan(px, h.zw))) continue;
    if (First == 0.0) discard;
    vec2 size = vec2(textureSize(Raw, 0));
    vec4 near = 1.0 / (vec4(px - h.xy, h.zw - px) + 1.0);
    color = (texture(Raw, vec2(h.x - 1.0, px.y) / size) * near.x + texture(Raw, vec2(px.x, h.y - 1.0) / size) * near.y
      + texture(Raw, vec2(h.z + 1.0, px.y) / size) * near.z + texture(Raw, vec2(px.x, h.w + 1.0) / size) * near.w) / dot(near, vec4(1));
    return;
  }
}`

const FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D Bg;    // the whole screen, first row at the top
uniform vec2 Screen;     // the screen's size in px
uniform float Coarser;   // mip levels already lost: the picture is smaller than the screen in DIP
uniform vec2 Origin;     // the window's top left on the screen
uniform float Height;    // the window's height
uniform vec4 Shape;      // the glass in window px: left, top, right, bottom
uniform float Radius;
uniform float Scale;     // px per DIP
uniform vec4 Tint;       // the theme's surface, and how much of it covers the glass
uniform float Shadow;
uniform vec4 Swell[${SWELLS}]; // x, y, reach, lift (px; below zero a dent)
uniform float Much[${SWELLS}]; // how much of a drop each is, 0-1
uniform vec2 Rush;       // which way the pointer's drop runs, and how fast (0-1)
uniform vec4 Ripple;     // x, y, ring radius, strength
uniform vec3 Lamp;       // a light over the glass: x, y, how far it is on
out vec4 color;

// Dock Labs' "Liquid" preset, with the blur it gives panels that carry text.
const float Refract = 40.0, Edge = 26.0, Dispersion = 0.25, Highlight = 0.9;
const float BlurLod = 1.0 + 4.5 * 0.4;
const float Inset = 22.0; // how far the shadow reaches
const vec2 LightDir = vec2(-0.6, -0.8);
const vec3 Luma = vec3(0.2126, 0.7152, 0.0722);

float saturate(float x) { return clamp(x, 0.0, 1.0); }

// Corners that join the straight sides without a jump in curvature.
vec2 cornerProfile(vec2 b, float r) {
  r = clamp(r, 0.0, min(b.x, b.y));
  float reach = min(r * 1.6, min(b.x, b.y));
  float v = 1.0 - 0.2928932188134525 * r / max(reach, 1e-6);
  float v2 = v * v;
  float a = b.x == b.y && r == b.x ? 0.0 : max(0.02, (2.0 * v2 * v2 - v2) / max(1.0 - v2, 1e-6));
  return vec2(reach, a);
}

float cornerDistance(vec2 q, float r, float a) {
  if (min(q.x, q.y) <= 0.0) return max(q.x, q.y) - r;
  if (r <= 0.0) return length(q);
  float n = length(q);
  vec2 v, slope;
  for (int i = 0; i < 2; ++i) {
    v = q / n;
    vec2 v2 = v * v, den = a + (1.0 - a) * v2, f = v2 * v2 / den;
    slope = 2.0 * v * v2 * (2.0 * a + (1.0 - a) * v2) / (den * den);
    n *= 1.0 + (f.x + f.y - 1.0) / dot(v, slope);
  }
  return (n - r) * dot(v, slope) / length(slope);
}

// How far up swell i is at px: 1 at its middle, 0 where the glass is flat.
float swell(int i, vec2 px, out vec2 away) {
  away = px - Swell[i].xy;
  float rush = length(Rush);
  if (i == 0 && rush > 0.001) {
    // Longer the way it runs, narrower across.
    vec2 along = Rush / rush, across = vec2(-along.y, along.x);
    away = along * dot(away, along) / (1.0 + 0.5 * rush) + across * dot(away, across) / (1.0 - 0.2 * rush);
  }
  away /= max(Swell[i].z, 1.0);
  float w = saturate(1.0 - dot(away, away));
  return w * w * w;
}

float dist(vec2 px, float r) {
  vec2 b = (Shape.zw - Shape.xy) * 0.5;
  vec2 profile = cornerProfile(b, r);
  float d = cornerDistance(abs(px - Shape.xy - b) - b + profile.x, profile.x, profile.y);
  vec2 away;
  for (int i = 0; i < ${SWELLS}; ++i) if (Swell[i].w != 0.0) d -= Swell[i].w * swell(i, px, away);
  return d;
}

vec3 bg(vec2 px, float lod) { return textureLod(Bg, (px + Origin) / Screen, max(lod - Coarser, 0.0)).rgb; }

vec3 blurred(vec2 px, float lod, float s) {
  return bg(px, lod) * 0.4
    + (bg(px + vec2(s, 0), lod) + bg(px - vec2(s, 0), lod) + bg(px + vec2(0, s), lod) + bg(px - vec2(0, s), lod)) * 0.15;
}

// The backdrop bent by off. Each colour bends a little further than the one
// before it, so the rim shows a soft spectrum rather than three pictures.
vec3 spectral(vec2 px, vec2 off, float lod, float s, float dispersion) {
  const vec2 Disc[4] = vec2[4](vec2(0.92, 0.38), vec2(-0.38, 0.92), vec2(0.35, -0.35), vec2(0.05, 0.10));
  vec3 sum = vec3(0), weight = vec3(0);
  for (int i = 0; i < 8; ++i) {
    float w = float(i) / 7.0;
    vec3 band = clamp(1.0 - abs(w - vec3(1, 0.5, 0)) * vec3(1.7, 2.2, 1.7), 0.0, 1.0);
    vec2 at = px + off * (1.0 + dispersion * (w - 0.5) * 1.2);
    vec2 o = Disc[i & 3] * s;
    sum += band * (bg(at + o, lod) + bg(at - o, lod));
    weight += band * 2.0;
  }
  return sum / weight;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, Height - gl_FragCoord.y);
  float d = dist(px, Radius);

  float shadow = 0.0;
  if (d >= 0.0 && Shadow > 0.0) {
    float inset = Inset * Scale;
    float below = dist(px - vec2(0, inset * 0.16), Radius);
    float far = (max(below, 0.0) * 0.75 + d * 0.25) / (inset * 0.34);
    shadow = Shadow * exp(-far * (0.85 + 0.30 * far)) * (1.0 - smoothstep(inset * 0.5, inset, d));
  }
  // Inside, the distance jumps where a corner meets a side, and fwidth with it.
  float cov = d < -2.0 ? 1.0 : saturate(0.5 - d / max(fwidth(d), 1e-3));
  if (cov <= 0.0) {
    color = vec4(0, 0, 0, shadow);
    return;
  }

  // Swollen, the glass is thicker: it bends more and its rim reaches further in.
  // A drop enlarges what is behind it, as water does; a dent makes it smaller.
  float drop = 0.0;
  vec2 bend = vec2(0), slope = vec2(0);
  for (int i = 0; i < ${SWELLS}; ++i) {
    if (Much[i] <= 0.0) continue;
    vec2 away;
    float up = swell(i, px, away);
    drop += up * Much[i];
    float way = sign(Swell[i].w);
    bend -= away * Swell[i].z * up * Much[i] * way;
    slope += away * 6.0 * pow(up, 2.0 / 3.0) * Much[i] * way;
  }
  drop = saturate(drop);

  float depth = max(-d, 0.0);
  vec2 size = Shape.zw - Shape.xy;
  float edge = clamp(Edge * Scale * (1.0 + 0.8 * drop), 1.0, max(min(size.x, size.y) * 0.4, 1.0));

  // The way out of the glass turns around the corner over the whole width of the
  // lens: with a smaller radius it would flip at the diagonal and show a crease.
  float turn = max(Radius, edge);
  vec2 g = vec2(dist(px + vec2(1, 0), turn) - dist(px - vec2(1, 0), turn), dist(px + vec2(0, 1), turn) - dist(px - vec2(0, 1), turn));
  float gl = length(g);
  vec2 n = gl > 1e-5 ? g / gl : vec2(0);

  // The lens bends hardest at the rim and eases out inwards, as a rounded slab does.
  // Its inner side is rounder than the outline, for the same reason.
  float within = mix(depth, max(-dist(px, turn), 0.0), smoothstep(0.0, edge * 0.6, depth));
  float t = saturate(1.0 - within / edge);
  float profile = mix(t * t * t, 1.0 - sqrt(saturate(1.0 - t * t)), 0.6);
  vec2 off = -n * Refract * Scale * (1.0 + 1.2 * drop) * profile + bend * 0.38;

  // A press: a ring of bent light runs out from it, and the glass gives way inside.
  float ring = 0.0;
  if (Ripple.w > 0.0) {
    vec2 v = px - Ripple.xy;
    float l = length(v);
    float x = (l - Ripple.z) / max(Ripple.z * 0.12, 9.0 * Scale);
    ring = exp(-x * x) * Ripple.w;
    off += (l > 1e-3 ? v / l : vec2(0)) * ring * (10.0 + Refract * 0.8) * Scale;
    off -= v * 0.06 * Ripple.w * saturate(1.0 - l / max(Ripple.z, 1.0));
  }

  // The drop is clearer than the glass around it.
  float lod = BlurLod - 0.9 * drop;
  float spread = exp2(lod) * 0.75 * Scale;
  vec3 col = dot(off, off) > 0.25 ? spectral(px, off, lod, spread, Dispersion * (1.0 + 0.6 * drop)) : blurred(px, lod, spread);

  // Vibrancy: what is under the glass reads a little richer and brighter.
  col = mix(vec3(dot(col, Luma)), col, 1.0 + 0.22 * Highlight) * (1.0 + 0.04 * Highlight);

  // Dock Labs turns its text dark over a light desktop. Here a theme owns the
  // text colours, so the glass takes on more of the theme's surface instead,
  // just enough for that text to be read. The rim, which carries none, stays clear.
  float ground = dot(Tint.rgb, Luma);
  float behind = dot(blurred(px + off, 5.0, 24.0 * Scale), Luma);
  float target = ground < 0.5 ? min(behind, 0.34) : max(behind, 0.72);
  float need = abs(behind - target) / max(abs(behind - ground), 1e-3);
  float tint = Tint.a * (1.0 - 0.3 * drop * (1.0 - Tint.a));
  col = mix(col, Tint.rgb, max(tint, need * (1.0 - t * t)));

  // The rim mirrors what lies around the glass, more the closer to the edge.
  // The light draws a thin line, strongest at the corner facing it and, passed
  // through, at the one across. The lamp lights the rim beside it most.
  vec2 lamp = Lamp.xy - px;
  vec2 toLight = normalize(mix(LightDir, normalize(lamp + 1e-3), Lamp.z * 0.6) + 1e-5);
  float near = Lamp.z * exp(-dot(lamp, lamp) / (12000.0 * Scale * Scale));
  float facing = dot(n, toLight);
  float lit = saturate(facing), back = saturate(-facing);
  float hair = 1.3 * max(Scale, 1.0);
  float rimLine = saturate(1.15 - depth / hair);
  float glint = 0.30 + 0.70 * lit * lit + 0.45 * back * back;
  vec3 around = bg(px + n * (depth * 2.0 + 8.0 * Scale), 3.0);
  col = mix(col, max(col, around * 1.5 + 0.03), Highlight * t * t * t * 0.7);
  float inner = saturate((depth - hair) / (edge * 0.10)) * t * t;
  col *= 1.0 - 0.30 * Highlight * inner * (1.0 - lit) * (1.0 - 0.6 * Tint.a);
  vec3 gathered = 0.45 + 0.55 * clamp(around + col, 0.0, 1.0);
  float pane = smoothstep(0.10, 0.62, t) * (1.0 - smoothstep(0.62, 0.95, t));
  float foot = smoothstep(0.25, 0.70, t) * (1.0 - smoothstep(0.70, 0.92, t));
  col += Highlight * (0.10 * lit * pane + 0.12 * back * foot) * gathered;
  col += Highlight * rimLine * glint * (0.55 + 0.45 * clamp(around * 2.0 + 0.2, 0.0, 1.0)) * (1.0 - 0.35 * Lamp.z + 2.2 * near);
  col += Highlight * near * (0.6 * t * t + 0.05) * gathered;
  float sheen = saturate(1.0 - (px.y - Shape.y) / size.y);
  col += Highlight * 0.045 * sheen * sheen;

  // A drop in the middle of the panel has no rim to catch the light, so its
  // own slope does: bright on the side facing it, a thinner glow across.
  float slant = dot(slope, LightDir);
  col += Highlight * (0.10 * max(slant, 0.0) + 0.04 * max(-slant, 0.0)) * gathered;
  col += ring * 0.16 * (0.4 + Highlight);

  color = vec4(clamp(col, 0.0, 1.0) * cov, cov) + (1.0 - cov) * vec4(0, 0, 0, shadow);
}`

const UNIFORMS = ['Screen', 'Coarser', 'Origin', 'Height', 'Shape', 'Radius', 'Scale', 'Tint', 'Shadow', 'Swell', 'Much', 'Rush', 'Ripple', 'Lamp']

interface Point {
  x: number
  y: number
}

/** A short move of the glass: since when, and where in the window. */
interface Move extends Point {
  at: number
}

const root = document.documentElement
const still = matchMedia('(prefers-reduced-motion: reduce)')

/**
 * Draws the panel as a piece of glass over a live picture of the screen. The
 * window is left out of screen capture meanwhile (window.ts), so the glass
 * never sees itself. The screen is only captured while the launcher is shown.
 */
class Glass {
  private canvas = document.getElementById('glass') as HTMLCanvasElement
  private panel = document.getElementById('root') as HTMLElement
  private video = document.createElement('video')
  private gl: WebGL2RenderingContext | null = null
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private glass: WebGLProgram | null = null
  private cleaner: WebGLProgram | null = null
  /** The screen as it was captured, and without the pointer. */
  private raw: WebGLTexture | null = null
  private clean: WebGLTexture | null = null
  private target: WebGLFramebuffer | null = null
  /** Size of the textures' storage, so they are only made again for another screen. */
  private stored = ''
  /** Whether the next picture is the first since the launcher was shown. */
  private first = true
  private area: ScreenArea | null = null
  private kept: Promise<MediaStream | null> | null = null
  private patience = 0
  /** Counts shows and hides, so a capture that arrives late is thrown away. */
  private run = 0
  private frame = 0
  private steppedAt = 0

  /** The pointer's drop: where the pointer is, how far the drop is up, and where it is, running after it. */
  private pointer: Point | null = null
  /** Where on the screen the pointer was of late: a picture that arrives now has it somewhere on that way. */
  private way: Move[] = []
  private drop = new motion.Spring(0, 22)
  private trailX = new motion.Spring(0, 32)
  private trailY = new motion.Spring(0, 32)
  private lamp = new motion.Spring(0, 12)
  private hold = new motion.Spring(0, 26)
  private held: Point = { x: 0, y: 0 }
  /** The glass's height, which runs after the panel's as results come and go. */
  private height = new motion.Spring(0, 40)
  private ring: (Move & { strength: number }) | null = null
  private dent: Move | null = null
  private wave: number | null = null
  private runner: (Move & { to: number }) | null = null

  constructor() {
    this.video.muted = true
    // Drawn at once: a frame later the results would have shown outside the glass.
    new ResizeObserver(() => this.resized()).observe(this.panel)
    window.addEventListener('resize', () => this.invalidate())
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      this.gl = null
      root.classList.remove('glass-live')
    })

    document.addEventListener('pointermove', (e) => {
      if (!this.moves()) return
      const before = this.pointer
      this.pointer = { x: e.clientX, y: e.clientY }
      // The panel opening, or growing, under a pointer that rests is not the pointer moving.
      if (!before || (before.x === e.clientX && before.y === e.clientY)) return
      this.drop.target = this.lamp.target = 1
      this.invalidate()
    })
    root.addEventListener('pointerleave', () => {
      this.drop.target = this.lamp.target = this.hold.target = 0
      this.invalidate()
    })
    document.addEventListener('pointerdown', (e) => {
      if (!this.moves()) return
      this.held = { x: e.clientX, y: e.clientY }
      this.hold.target = -0.6
      this.ring = { ...this.held, at: performance.now(), strength: 1 }
      this.invalidate()
    })
    for (const end of ['pointerup', 'pointercancel']) {
      document.addEventListener(end, () => {
        this.hold.target = 0
        this.invalidate()
      })
    }
  }

  /**
   * Keeps Lume unseen until it is shown with its glass, and the capture warm: starting the first one
   * takes Windows some 400 ms, starting another beside it 20. So one of the whole desktop is left
   * going, the size of a stamp and once a minute, and nothing ever reads it.
   */
  ready() {
    if (root.dataset.material !== 'liquid') return
    if (!this.area) root.classList.add('glass-wait')
    try {
      this.gl ??= this.setup()
    } catch {
      // show() tries again, and says so.
    }
    const mandatory = { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:-1:0', maxFrameRate: 1 / 60, maxWidth: 64, maxHeight: 64 }
    this.kept ??= navigator.mediaDevices.getUserMedia({ video: { mandatory } as MediaTrackConstraints }).then(
      (stream) => {
        stream.getVideoTracks()[0].onended = () => (this.kept = null)
        return stream
      },
      (err) => {
        console.error('[glass] could not keep the capture warm, so the glass comes in later:', err)
        return (this.kept = null)
      },
    )
  }

  async show(area: ScreenArea) {
    this.hide()
    const run = this.run
    this.area = area
    this.patience = window.setTimeout(() => {
      root.classList.add('glass-late')
      root.classList.remove('glass-wait')
    }, PATIENCE)
    try {
      this.gl ??= this.setup()
      // The pointer is in the picture too (Electron ignores `cursor: 'never'`): see CLEAN.
      const stream = await navigator.mediaDevices.getDisplayMedia({
        // The glass blurs over some 8 px, so half the screen's size loses nothing and costs far less.
        // Both sides are given: with the width alone, a portrait screen comes at a fifth of its size.
        video: {
          frameRate: 60,
          width: Math.round((area.width * devicePixelRatio) / 2),
          height: Math.round((area.height * devicePixelRatio) / 2),
        },
      })
      if (run !== this.run) return stop(stream)
      this.video.srcObject = stream
      const next = () => {
        if (run !== this.run) return
        this.upload()
        if (!root.classList.contains('glass-live')) {
          clearTimeout(this.patience)
          root.classList.add('glass-live')
          root.classList.remove('glass-wait')
          this.height.rest(this.panel.offsetHeight)
          if (this.moves()) this.wave = performance.now()
        }
        this.invalidate()
        this.video.requestVideoFrameCallback(next)
      }
      this.video.requestVideoFrameCallback(next)
      await this.video.play()
    } catch (err) {
      if (run !== this.run) return
      // Without a picture of the screen the text would sit on a sharp desktop.
      console.error('[glass] could not draw the glass, so the panel is solid:', err)
      this.panel.style.background = 'rgb(var(--surface-rgb))'
      clearTimeout(this.patience)
      root.classList.remove('glass-wait')
    }
  }

  hide() {
    this.run++
    this.area = null
    this.first = true
    this.way = []
    cancelAnimationFrame(this.frame)
    this.frame = this.steppedAt = 0
    for (const spring of [this.drop, this.lamp, this.hold]) spring.rest(0)
    this.ring = this.dent = this.runner = this.wave = this.pointer = null
    this.panel.style.background = this.panel.style.clipPath = ''
    clearTimeout(this.patience)
    root.classList.remove('glass-live', 'glass-late')
    this.ready()
    if (this.video.srcObject) stop(this.video.srcObject as MediaStream)
    this.video.srcObject = null
  }

  /** The pointer is here on the screen now, over the glass or not. */
  follow(at: ScreenPoint) {
    if (this.area) this.way.push({ ...at, at: performance.now() })
  }

  /** The selection moved with the keyboard: a drop runs along the panel's side to its new row. */
  runTo(from: Element, to: Element) {
    if (!this.moves()) return
    const [a, b] = [from, to].map((row) => row.getBoundingClientRect())
    this.runner = { x: this.panel.offsetLeft, y: a.top + a.height / 2, to: b.top + b.height / 2, at: performance.now() }
    this.invalidate()
  }

  /** Something landed on the glass: it gives way there, springs back, and a ring runs out from it. */
  splash(x: number, y: number) {
    if (!this.moves()) return
    this.dent = { x, y, at: performance.now() }
    this.ring = { ...this.dent, strength: 1.3 }
    this.invalidate()
  }

  private moves() {
    return !!this.area && root.dataset.animate !== 'false' && !still.matches
  }

  private invalidate() {
    if (this.area && !this.frame) this.frame = requestAnimationFrame(() => this.paint())
  }

  private resized() {
    if (!this.area || !root.classList.contains('glass-live')) return
    const height = this.panel.offsetHeight
    if (this.moves()) {
      this.height.target = height
      // The window has already shrunk to the panel and its padding, so the glass can only start from there.
      this.height.value = Math.min(this.height.value, height + 24)
    } else this.height.rest(height)
    this.paint()
  }

  /** Moves everything on by the time that passed, draws, and asks for another frame while anything still moves. */
  private paint() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    const now = performance.now()
    const dt = this.steppedAt ? Math.min((now - this.steppedAt) / 1000, 0.05) : 0
    const { drop, trailX, trailY, lamp, hold, height } = this
    const pointer = this.pointer ?? { x: 0, y: 0 }

    // The drop rises where the pointer is, then runs after it, never far behind.
    if (drop.value === 0) {
      trailX.rest(pointer.x)
      trailY.rest(pointer.y)
    } else {
      for (const [trail, at] of [[trailX, pointer.x], [trailY, pointer.y]] as const) {
        trail.target = at
        trail.wobble(dt)
        trail.value = Math.min(Math.max(trail.value, at - 40), at + 40)
      }
    }
    drop.step(dt)
    lamp.step(dt)
    hold.wobble(dt)
    height.step(dt)
    const over = (move: { at: number } | null, last: number) => !!move && now - move.at >= last * 1000
    if (over(this.ring, motion.RIPPLE)) this.ring = null
    if (over(this.dent, motion.SPLASH)) this.dent = null
    if (over(this.runner, motion.RUN)) this.runner = null
    if (this.wave !== null && now - this.wave >= motion.SWEEP * 1000) this.wave = null

    this.draw(now)
    const moving =
      this.ring || this.dent || this.runner || this.wave !== null || [drop, trailX, trailY, lamp, hold, height].some((spring) => !spring.settled)
    this.steppedAt = moving ? now : 0
    if (moving) this.invalidate()
  }

  private setup(): WebGL2RenderingContext {
    const gl = this.canvas.getContext('webgl2', { antialias: false, depth: false })
    if (!gl || gl.isContextLost()) throw new Error('WebGL 2 is not available')
    const [glass, cleaner] = [FRAGMENT, CLEAN].map((fragment) => {
      const program = gl.createProgram()!
      for (const [type, source] of [
        [gl.VERTEX_SHADER, VERTEX],
        [gl.FRAGMENT_SHADER, fragment],
      ] as const) {
        const shader = gl.createShader(type)!
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader')
        gl.attachShader(program, shader)
      }
      gl.linkProgram(program)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program')
      return program
    })
    this.glass = glass
    this.cleaner = cleaner
    for (const name of UNIFORMS) this.uniforms[name] = gl.getUniformLocation(glass, name)
    for (const name of ['Hole', 'First']) this.uniforms[name] = gl.getUniformLocation(cleaner, name)
    this.raw = this.clean = this.target = null
    this.stored = ''
    return gl
  }

  private upload() {
    const { gl, video, uniforms } = this
    if (!gl) return
    const [w, h] = [video.videoWidth, video.videoHeight]
    if (this.stored !== w + 'x' + h) {
      this.stored = w + 'x' + h
      this.first = true
      // Immutable storage cannot be resized, so another screen gets new textures.
      const texture = (old: WebGLTexture | null, levels: number, filter: number) => {
        gl.deleteTexture(old)
        const made = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, made)
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        return made
      }
      this.raw = texture(this.raw, 1, gl.LINEAR)
      this.clean = texture(this.clean, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.LINEAR_MIPMAP_LINEAR)
      gl.bindFramebuffer(gl.FRAMEBUFFER, (this.target ??= gl.createFramebuffer()))
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.clean, 0)
    }
    gl.bindTexture(gl.TEXTURE_2D, this.raw)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, video)

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.cleaner)
    gl.uniform4fv(uniforms.Hole, this.holes(w))
    gl.uniform1f(uniforms.First, this.first ? 1 : 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.first = false

    gl.bindTexture(gl.TEXTURE_2D, this.clean)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  /** The boxes, in the picture's own px, that hold the pointer wherever it was on its last way. */
  private holes(width: number): Float32Array {
    const holes = new Float32Array(HOLES * 4).fill(-1)
    const { area } = this
    if (!area) return holes
    this.way = motion.lately(this.way, performance.now(), LATE)
    const scale = width / area.width
    const each = Math.ceil(this.way.length / HOLES)
    for (let i = 0; i * each < this.way.length; i++) {
      // Each piece begins where the one before it ended, so a fast pointer leaves no gap between them.
      const piece = this.way.slice(Math.max(i * each - 1, 0), (i + 1) * each)
      const [xs, ys] = [piece.map((p) => p.x - area.x), piece.map((p) => p.y - area.y)]
      // The pointer's picture reaches down and right of its hot spot; a text cursor's, to every side.
      holes.set([Math.min(...xs) - 16, Math.min(...ys) - 16, Math.max(...xs) + 48, Math.max(...ys) + 48].map((v) => v * scale), i * 4)
    }
    return holes
  }

  /** Every swell of the glass now: x, y, reach and lift in DIP, and how much of a drop it is. */
  private swells(now: number): number[][] {
    const { offsetLeft: left, offsetTop: top, offsetWidth: width } = this.panel
    const since = (at: number) => (now - at) / 1000
    const all = [
      [this.trailX.value, this.trailY.value, 92, 9 * this.drop.value, this.drop.value],
      [this.held.x, this.held.y, 76, 9 * this.hold.value, Math.min(Math.abs(this.hold.value), 1)],
    ]
    if (this.dent) {
      const much = motion.splash(since(this.dent.at))
      all.push([this.dent.x, this.dent.y, 90, 10 * much, Math.min(Math.abs(much), 1)])
    }
    if (this.wave !== null) {
      const reach = 130
      all.push([left - reach + ((width + 2 * reach) * since(this.wave)) / motion.SWEEP, top, reach, 9, 0.7])
    }
    if (this.runner) {
      const { x, y, to, at } = this.runner
      const [along, much] = motion.run(since(at))
      all.push([x, y + (to - y) * along, 64, 9 * much, 0.8 * much])
    }
    return all
  }

  private draw(now: number) {
    const { gl, area, uniforms, video, panel, canvas } = this
    if (!gl || !area || !this.stored || !video.videoWidth) return
    const scale = devicePixelRatio
    const width = Math.round(innerWidth * scale)
    const height = Math.round(innerHeight * scale)
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    const { offsetLeft: left, offsetTop: top, offsetWidth, offsetHeight } = panel
    const glass = this.height.value
    panel.style.clipPath = glass < offsetHeight - 0.5 ? `inset(0 0 ${offsetHeight - glass}px)` : ''

    // `rgba(r, g, b, a)`, or `rgb(r, g, b)` when it is opaque. See --glass-tint in base.css.
    const [r, g, b, a = 1] = (getComputedStyle(canvas).getPropertyValue('--glass-tint').match(/[\d.]+/g) ?? []).map(Number)
    const swells = this.swells(now)
    const swell = new Float32Array(SWELLS * 4)
    const much = new Float32Array(SWELLS)
    swells.forEach((one, i) => {
      swell.set(one.slice(0, 4).map((v) => v * scale), i * 4)
      much[i] = one[4]
    })
    const [vx, vy] = [this.trailX.velocity, this.trailY.velocity]
    const rush = 1 / Math.max(Math.hypot(vx, vy), 1400)
    const [radius, strength] = this.ring ? motion.ripple((now - this.ring.at) / 1000) : [0, 0]

    gl.useProgram(this.glass)
    gl.viewport(0, 0, width, height)
    gl.uniform2f(uniforms.Screen, area.width * scale, area.height * scale)
    gl.uniform1f(uniforms.Coarser, Math.log2(area.width / video.videoWidth))
    gl.uniform2f(uniforms.Origin, (window.screenX - area.x) * scale, (window.screenY - area.y) * scale)
    gl.uniform1f(uniforms.Height, height)
    gl.uniform4f(uniforms.Shape, left * scale, top * scale, (left + offsetWidth) * scale, (top + glass) * scale)
    gl.uniform1f(uniforms.Radius, parseFloat(getComputedStyle(panel).borderTopLeftRadius) * scale)
    gl.uniform1f(uniforms.Scale, scale)
    gl.uniform4f(uniforms.Tint, r / 255, g / 255, b / 255, a)
    gl.uniform1f(uniforms.Shadow, root.dataset.shadow === 'off' ? 0 : 0.35)
    gl.uniform4fv(uniforms.Swell, swell)
    gl.uniform1fv(uniforms.Much, much)
    gl.uniform2f(uniforms.Rush, vx * rush, vy * rush)
    gl.uniform4f(uniforms.Ripple, (this.ring?.x ?? 0) * scale, (this.ring?.y ?? 0) * scale, radius * scale, strength * (this.ring?.strength ?? 0))
    gl.uniform3f(uniforms.Lamp, (this.pointer?.x ?? 0) * scale, (this.pointer?.y ?? 0) * scale, this.lamp.value)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
}

function stop(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop()
}

export const glass = new Glass()
