(function (global) {
  'use strict';

  const MathLib = global.PrismMath;

  const VERTEX_SHADER_SRC = `
    precision highp float;
    attribute vec2 a_pos;
    attribute vec2 a_uv;
    attribute vec3 a_bary;
    uniform float u_useHomography;
    varying vec2 v_stagePos;
    varying vec2 v_uv;
    varying vec3 v_bary;

    void main() {
      v_stagePos = a_pos;
      v_uv = a_uv;
      v_bary = a_bary;
      vec2 clip = vec2(a_pos.x * 2.0 - 1.0, 1.0 - a_pos.y * 2.0);
      gl_Position = vec4(clip, 0.0, 1.0);
    }
  `;

  const FRAG_COMMON_HEAD = `
    precision highp float;
    varying vec2 v_stagePos;
    varying vec2 v_uv;
    varying vec3 v_bary;

    uniform float u_useHomography;
    uniform mat3 u_invH;
    uniform int u_shapeType;     // 0=quad/mesh, 1=triangle, 2=circle, 3=mask
    uniform float u_time;
    uniform vec2 u_resolution;
    uniform vec2 u_surfaceSize;  // physical aspect ratio estimate (w, h)
    uniform vec4 u_feather;      // left, right, top, bottom
    uniform float u_cornerRadius;
    uniform float u_opacity;
    uniform float u_brightness;
    uniform float u_contrast;
    uniform float u_saturation;
    uniform float u_hue;
    uniform float u_gamma;
    uniform float u_invert;
    uniform float u_blendMode;   // 0=normal, 1=additive, 2=screen, 3=multiply
    uniform vec4 u_uvTransform;  // panX, panY, zoom, rotRad
    uniform vec2 u_uvFlip;       // flipX, flipY (-1 or 1)
    uniform float u_fitMode;     // 0=stretch, 1=cover, 2=contain
    uniform float u_mediaAspect;
    uniform float u_surfaceAspect;
    uniform vec3 u_colorA;
    uniform vec3 u_colorB;
    uniform vec3 u_colorC;
    uniform float u_speed;
    uniform float u_intensity;
    uniform float u_audioLevel;
    uniform float u_audioBass;
    uniform float u_audioTreble;
    uniform float u_audioReact;
    uniform float u_isMaskPreview;
    uniform sampler2D u_tex;

    vec2 computeSurfaceUV(out bool inside) {
      inside = true;
      if (u_useHomography > 0.5) {
        vec3 uvw = u_invH * vec3(v_stagePos, 1.0);
        if (uvw.z <= 0.0001) {
          inside = false;
          return vec2(0.0);
        }
        vec2 uv = uvw.xy / uvw.z;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
          inside = false;
        }
        return uv;
      }
      return v_uv;
    }

    vec2 transformContentUV(vec2 uv) {
      vec2 p = uv - 0.5;
      // Fit mode adjustment (Cover or Contain)
      if (u_fitMode > 0.5 && u_mediaAspect > 0.01 && u_surfaceAspect > 0.01) {
        float ratio = u_surfaceAspect / u_mediaAspect;
        if (u_fitMode < 1.5) {
          // Cover
          if (ratio > 1.0) p.y /= ratio;
          else p.x *= ratio;
        } else {
          // Contain
          if (ratio > 1.0) p.x *= ratio;
          else p.y /= ratio;
        }
      }
      p *= u_uvFlip;
      float z = max(0.1, u_uvTransform.z);
      p /= z;
      float c = cos(u_uvTransform.w);
      float s = sin(u_uvTransform.w);
      p = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
      p += vec2(u_uvTransform.x, u_uvTransform.y);
      return p + 0.5;
    }

    float computeShapeAlpha(vec2 uv) {
      float a = 1.0;
      if (u_shapeType == 2) {
        // Circle / Ellipse
        float d = length((uv - 0.5) * 2.0);
        if (d > 1.0) return 0.0;
        float rf = max(max(u_feather.x, u_feather.y), max(u_feather.z, u_feather.w));
        a *= smoothstep(1.0, max(0.02, 0.992 - rf * 1.4), d);
      } else if (u_shapeType == 1) {
        // Triangle edge feather via barycentric coords
        float f = max(max(u_feather.x, u_feather.y), max(u_feather.z, u_feather.w));
        float minB = min(v_bary.x, min(v_bary.y, v_bary.z));
        if (f > 0.002) {
          a *= smoothstep(0.0, f * 0.6, minB);
        }
      } else {
        // Quad / Mesh / Mask feather & rounded corners
        if (u_feather.x > 0.001) a *= smoothstep(0.0, u_feather.x, uv.x);
        if (u_feather.y > 0.001) a *= smoothstep(0.0, u_feather.y, 1.0 - uv.x);
        if (u_feather.z > 0.001) a *= smoothstep(0.0, u_feather.z, uv.y);
        if (u_feather.w > 0.001) a *= smoothstep(0.0, u_feather.w, 1.0 - uv.y);
        if (u_cornerRadius > 0.002) {
          float r = min(0.49, u_cornerRadius);
          vec2 q = abs(uv - 0.5) - (vec2(0.5) - r);
          float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
          a *= 1.0 - smoothstep(-0.006, 0.004, dist);
        }
      }
      return a;
    }

    vec3 hueShift(vec3 col, float angle) {
      const vec3 k = vec3(0.57735);
      float cosAngle = cos(angle);
      return col * cosAngle + cross(k, col) * sin(angle) + k * dot(k, col) * (1.0 - cosAngle);
    }

    vec4 finalizeColor(vec4 rawCol, vec2 uv) {
      float shapeA = computeShapeAlpha(uv);
      if (shapeA <= 0.0005) discard;

      if (u_shapeType == 3) {
        // Occlusion / Blackout Mask
        float maskA = clamp(u_opacity * shapeA, 0.0, 1.0);
        if (u_isMaskPreview > 0.5) {
          float stripes = step(0.5, fract((uv.x + uv.y) * 14.0));
          vec3 tint = mix(vec3(0.04, 0.01, 0.02), vec3(0.28, 0.05, 0.12), stripes * 0.45);
          return vec4(tint, maskA);
        }
        return vec4(0.0, 0.0, 0.0, maskA);
      }

      vec3 c = rawCol.rgb;
      if (u_invert > 0.5) c = 1.0 - c;
      c = (c - 0.5) * u_contrast + 0.5 + u_brightness;
      float luma = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(luma), c, u_saturation);
      if (abs(u_hue) > 0.001) c = hueShift(c, u_hue);
      c = clamp(c, 0.0, 1.0);
      c = pow(c, vec3(1.0 / max(0.15, u_gamma)));

      // Audio pulse modulation if enabled
      float pulse = 1.0 + u_audioReact * u_audioBass * 0.45;
      c = clamp(c * pulse, 0.0, 1.0);

      float outA = clamp(rawCol.a * u_opacity * shapeA, 0.0, 1.0);
      if (u_blendMode > 1.5) {
        // Screen (2) or Multiply (3) expect premultiplied color channel
        return vec4(c * outA, outA);
      }
      return vec4(c, outA);
    }
  `;

  const FRAG_SHADERS = {
    media: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        if (u_shapeType == 3) {
          gl_FragColor = finalizeColor(vec4(0.0, 0.0, 0.0, 1.0), uv);
          return;
        }
        vec2 tuv = transformContentUV(uv);
        if (u_fitMode > 1.5 && (tuv.x < 0.0 || tuv.x > 1.0 || tuv.y < 0.0 || tuv.y > 1.0)) {
          discard;
        }
        vec4 tex = texture2D(u_tex, clamp(tuv, 0.0, 1.0));
        gl_FragColor = finalizeColor(tex, uv);
      }
    `,

    solid: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 tuv = transformContentUV(uv);
        float g = clamp(tuv.x * 0.55 + tuv.y * 0.45, 0.0, 1.0);
        vec3 col = mix(u_colorA, u_colorB, g);
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    aurora: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 p = (transformContentUV(uv) - 0.5) * 2.2;
        float t = u_time * u_speed * 0.55 + u_audioBass * u_audioReact * 0.6;
        for (int i = 1; i <= 4; i++) {
          float fi = float(i);
          p.x += 0.35 / fi * sin(fi * 2.1 * p.y + t + fi * 1.4);
          p.y += 0.32 / fi * cos(fi * 1.9 * p.x + t * 0.85);
        }
        float w1 = 0.5 + 0.5 * sin(p.x * 1.8 + p.y * 1.4 + t);
        float w2 = 0.5 + 0.5 * cos(p.y * 2.2 - p.x * 1.1 - t * 0.7);
        vec3 col = mix(u_colorA, u_colorB, w1);
        col = mix(col, u_colorC, pow(w2, 1.6) * u_intensity);
        float shimmer = 0.14 * pow(max(0.0, sin(p.x * 4.0 + t)), 4.0);
        col += shimmer * u_colorC;
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    grid: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 p = transformContentUV(uv);
        float t = u_time * u_speed;
        float cells = 10.0 + u_intensity * 6.0;
        vec2 gv = fract(vec2(p.x * cells, p.y * cells - t * 0.8));
        vec2 d = min(gv, 1.0 - gv);
        float line = 1.0 - smoothstep(0.02, 0.065, min(d.x, d.y));
        float pulse = 0.5 + 0.5 * sin(p.y * 8.0 - t * 3.0 + u_audioBass * 4.0 * u_audioReact);
        vec3 bg = mix(u_colorA * 0.12, u_colorB * 0.25, 1.0 - p.y);
        vec3 lineCol = mix(u_colorB, u_colorC, pulse);
        float glow = exp(-12.0 * min(d.x, d.y)) * 0.45 * u_intensity;
        vec3 col = bg + lineCol * (line + glow);
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    plasma: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 p = (transformContentUV(uv) - 0.5) * (3.0 + u_intensity * 2.0);
        float t = u_time * u_speed * 0.9;
        float v = sin(p.x + t) + sin(p.y + t * 0.8) + sin((p.x + p.y + t) * 0.7);
        float cx = p.x + 0.5 * sin(t * 0.5);
        float cy = p.y + 0.5 * cos(t * 0.35);
        v += sin(sqrt(cx * cx + cy * cy + 1.0) * 2.5 - t * 1.4);
        float k = 0.5 + 0.5 * sin(v * 1.4);
        float m = 0.5 + 0.5 * cos(v * 1.1 + 1.5);
        vec3 col = mix(u_colorA, u_colorB, k);
        col = mix(col, u_colorC, m * 0.75);
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    voronoi: FRAG_COMMON_HEAD + `
      vec2 hash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 p = transformContentUV(uv) * (4.0 + u_intensity * 3.0);
        float t = u_time * u_speed * 0.85;
        vec2 n = floor(p);
        vec2 f = fract(p);
        float md = 8.0;
        float md2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = hash22(n + g);
            o = 0.5 + 0.45 * sin(t + 6.2831 * o);
            vec2 r = g + o - f;
            float d = dot(r, r);
            if (d < md) { md2 = md; md = d; }
            else if (d < md2) { md2 = d; }
          }
        }
        float edge = sqrt(md2) - sqrt(md);
        float vein = 1.0 - smoothstep(0.02, 0.14, edge);
        float core = exp(-2.5 * sqrt(md));
        vec3 col = mix(u_colorA * 0.2, u_colorB, core);
        col += u_colorC * vein * (0.9 + u_audioTreble * u_audioReact);
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    trace: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        float t = u_time * u_speed;
        // Architectural perimeter laser scanner + diagonal sweep
        float borderDist = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
        float perim = 1.0 - smoothstep(0.008, 0.032, borderDist);

        // Traveling laser dot around perimeter [0..4]
        float phase = fract(t * 0.28) * 4.0;
        float seg = 0.0;
        if (uv.y < 0.06 && phase < 1.0) seg = 1.0 - abs(uv.x - phase);
        else if (uv.x > 0.94 && phase >= 1.0 && phase < 2.0) seg = 1.0 - abs(uv.y - (phase - 1.0));
        else if (uv.y > 0.94 && phase >= 2.0 && phase < 3.0) seg = 1.0 - abs((1.0 - uv.x) - (phase - 2.0));
        else if (uv.x < 0.06 && phase >= 3.0) seg = 1.0 - abs((1.0 - uv.y) - (phase - 3.0));
        float laser = pow(clamp(seg, 0.0, 1.0), 6.0) * perim;

        // Inner wireframe cross & scanline
        float scan = exp(-26.0 * abs(uv.y - fract(t * 0.35)));
        float diag = exp(-45.0 * abs(uv.x - uv.y)) + exp(-45.0 * abs(uv.x + uv.y - 1.0));
        vec3 col = u_colorA * 0.08;
        col += u_colorB * (perim * 0.75 + diag * 0.35 * u_intensity);
        col += u_colorC * (laser * 1.4 + scan * 0.65);
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    particles: FRAG_COMMON_HEAD + `
      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 tuv = (transformContentUV(uv) - 0.5) * 6.0;
        float t = u_time * u_speed * 0.5;
        vec3 col = mix(u_colorA * 0.08, u_colorB * 0.16, uv.y);
        for (int layer = 0; layer < 3; layer++) {
          float fl = float(layer);
          vec2 p = tuv * (1.0 + fl * 0.6) + vec2(t * (0.2 + fl * 0.1), -t * 0.15);
          vec2 id = floor(p);
          vec2 gv = fract(p) - 0.5;
          float n = hash21(id + fl * 13.7);
          vec2 offs = vec2(sin(n * 42.0 + t), cos(n * 29.0 - t)) * 0.32;
          float d = length(gv - offs);
          float spark = (0.025 + 0.02 * u_intensity) / (d * d + 0.004);
          spark *= smoothstep(0.5, 0.1, d);
          vec3 sCol = mix(u_colorB, u_colorC, fract(n * 7.3));
          col += sCol * spark * 0.22 * (1.0 + u_audioLevel * u_audioReact);
        }
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `,

    spectrum: FRAG_COMMON_HEAD + `
      void main() {
        bool inside;
        vec2 uv = computeSurfaceUV(inside);
        if (!inside) discard;
        vec2 p = (transformContentUV(uv) - 0.5) * 2.0;
        float t = u_time * u_speed;
        float r = length(p);
        float ang = atan(p.y, p.x);
        float energy = max(0.18, u_audioLevel * 0.9 + 0.25 * (0.5 + 0.5 * sin(t * 2.4)));
        float bass = max(0.15, u_audioBass + 0.2 * sin(t * 1.8));
        float wave = 0.08 * sin(ang * 8.0 + t * 3.0) * energy + 0.05 * cos(ang * 16.0 - t * 4.5);
        float rings = 0.0;
        for (int i = 1; i <= 4; i++) {
          float fi = float(i) * 0.21;
          float rad = fi + wave * (1.0 + float(i) * 0.2) + bass * 0.08;
          rings += exp(-55.0 * abs(r - rad));
        }
        float radialBars = pow(0.5 + 0.5 * sin(ang * 24.0), 8.0) * smoothstep(0.95, 0.2, r) * energy;
        vec3 col = u_colorA * 0.12 + u_colorB * rings * 0.7 + u_colorC * (radialBars * 0.8 + exp(-6.0 * r) * bass * 0.5);
        gl_FragColor = finalizeColor(vec4(col, 1.0), uv);
      }
    `
  };

  const POST_VERT_SRC = `
    precision highp float;
    attribute vec2 a_pos;
    varying vec2 v_uv;
    uniform float u_flipX;
    uniform float u_flipY;
    uniform float u_overscan;
    void main() {
      vec2 uv = a_pos;
      // Flip X (rear projection) / Flip Y (ceiling mount)
      if (u_flipX > 0.5) uv.x = 1.0 - uv.x;
      if (u_flipY > 0.5) uv.y = 1.0 - uv.y;
      v_uv = uv;
      vec2 clip = (a_pos * 2.0 - 1.0) * u_overscan;
      gl_Position = vec4(clip, 0.0, 1.0);
    }
  `;

  const POST_FRAG_SRC = `
    precision highp float;
    varying vec2 v_uv;
    uniform sampler2D u_sceneTex;
    uniform vec2 u_resolution;
    uniform float u_masterBright;
    uniform float u_masterContrast;
    uniform float u_masterGamma;
    uniform vec3 u_rgbGain;
    uniform int u_calibMode; // 0=off, 1=grid+circles, 2=focus checker, 3=white, 4=red, 5=green, 6=blue
    uniform float u_calibDim;

    vec3 renderCalibration(vec2 uv) {
      if (u_calibMode == 3) return vec3(1.0);
      if (u_calibMode == 4) return vec3(1.0, 0.0, 0.0);
      if (u_calibMode == 5) return vec3(0.0, 1.0, 0.0);
      if (u_calibMode == 6) return vec3(0.0, 0.0, 1.0);

      vec2 px = uv * u_resolution;
      if (u_calibMode == 2) {
        // Focus checkerboard + fine 1px lines
        float sq = mod(floor(px.x / 32.0) + floor(px.y / 32.0), 2.0);
        float fine = mod(floor(px.x / 4.0) + floor(px.y / 4.0), 2.0);
        float centerBox = step(abs(uv.x - 0.5), 0.16) * step(abs(uv.y - 0.5), 0.16);
        float v = mix(sq * 0.88 + 0.06, fine, centerBox);
        return vec3(v);
      }

      // Mode 1: Precision alignment grid + circles + safe border
      vec3 bg = vec3(0.03, 0.04, 0.07);
      float cols = 16.0;
      float rows = max(6.0, floor(16.0 * (u_resolution.y / max(1.0, u_resolution.x)) + 0.5));
      vec2 g = fract(vec2(uv.x * cols, uv.y * rows));
      vec2 d = min(g, 1.0 - g);
      float gridLine = 1.0 - smoothstep(0.015, 0.04, min(d.x, d.y));
      float border = step(uv.x, 0.005) + step(0.995, uv.x) + step(uv.y, 0.005) + step(0.995, uv.y);

      float aspect = u_resolution.x / max(1.0, u_resolution.y);
      vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
      float r = length(p);
      float c1 = exp(-280.0 * abs(r - 0.45));
      float c2 = exp(-280.0 * abs(r - 0.25));
      float crossHair = exp(-450.0 * abs(p.x)) + exp(-450.0 * abs(p.y));
      float diag = exp(-320.0 * abs(abs(uv.x - 0.5) - abs(uv.y - 0.5)));

      vec3 res = bg;
      res += vec3(0.22, 0.65, 0.95) * gridLine * 0.55;
      res += vec3(0.95, 0.35, 0.78) * (c1 + c2) * 0.85;
      res += vec3(0.95, 0.98, 1.0) * (clamp(crossHair, 0.0, 1.0) * 0.65 + clamp(border, 0.0, 1.0) * 0.9 + diag * 0.35);
      return clamp(res, 0.0, 1.0);
    }

    void main() {
      vec4 scene = texture2D(u_sceneTex, v_uv);
      vec3 col = scene.rgb;

      if (u_calibMode > 0) {
        vec3 calib = renderCalibration(v_uv);
        if (u_calibMode >= 2) {
          col = calib;
        } else {
          col = mix(col, max(col, calib), 0.75);
        }
      }

      col = (col - 0.5) * u_masterContrast + 0.5 + u_masterBright;
      col *= u_rgbGain;
      col = clamp(col, 0.0, 1.0);
      col = pow(col, vec3(1.0 / max(0.2, u_masterGamma)));
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function hexToVec3(hex) {
    if (!hex || typeof hex !== 'string') return [0.35, 0.9, 1.0];
    let h = hex.replace('#', '').trim();
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(h, 16);
    if (Number.isNaN(n)) return [0.35, 0.9, 1.0];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('Shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function linkProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('Program link error:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  class PrismRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.gl = null;
      this.programs = {};
      this.postProgram = null;
      this.vbo = null;
      this.postVbo = null;
      this.fbo = null;
      this.fboTex = null;
      this.fboWidth = 0;
      this.fboHeight = 0;
      this.textures = new Map();
      this.fallbackTex = null;
      this.startTime = performance.now();
      this.contextLost = false;
      this._initGL();
    }

    _initGL() {
      const opts = {
        alpha: false,
        antialias: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance'
      };
      const gl = this.canvas.getContext('webgl', opts) || this.canvas.getContext('experimental-webgl', opts);
      if (!gl) {
        console.warn('WebGL unavailable');
        return;
      }
      this.gl = gl;

      this.canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        this.contextLost = true;
      });
      this.canvas.addEventListener('webglcontextrestored', () => {
        this.contextLost = false;
        this._buildResources();
      });

      this._buildResources();
    }

    _buildResources() {
      const gl = this.gl;
      if (!gl) return;
      this.programs = {};
      this.textures.clear();

      for (const key of Object.keys(FRAG_SHADERS)) {
        const prog = linkProgram(gl, VERTEX_SHADER_SRC, FRAG_SHADERS[key]);
        if (prog) {
          this.programs[key] = this._introspectProgram(prog);
        }
      }
      const postProg = linkProgram(gl, POST_VERT_SRC, POST_FRAG_SRC);
      if (postProg) {
        this.postProgram = this._introspectProgram(postProg);
      }

      this.vbo = gl.createBuffer();
      this.postVbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.postVbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([
          0, 0, 1, 0, 1, 1,
          0, 0, 1, 1, 0, 1
        ]),
        gl.STATIC_DRAW
      );

      // 1x1 dark fallback texture
      this.fallbackTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.fallbackTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([14, 18, 32, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      this.fboWidth = 0;
      this.fboHeight = 0;
    }

    _introspectProgram(prog) {
      const gl = this.gl;
      const uniforms = {};
      const numU = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < numU; i++) {
        const info = gl.getActiveUniform(prog, i);
        if (info) uniforms[info.name] = gl.getUniformLocation(prog, info.name);
      }
      const attribs = {};
      const numA = gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES);
      for (let i = 0; i < numA; i++) {
        const info = gl.getActiveAttrib(prog, i);
        if (info) attribs[info.name] = gl.getAttribLocation(prog, info.name);
      }
      return { prog, uniforms, attribs };
    }

    _ensureFBO(width, height) {
      const gl = this.gl;
      if (this.fbo && this.fboWidth === width && this.fboHeight === height) return;
      if (this.fboTex) gl.deleteTexture(this.fboTex);
      if (this.fbo) gl.deleteFramebuffer(this.fbo);

      this.fboWidth = width;
      this.fboHeight = height;

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      this.fboTex = tex;
      this.fbo = fbo;
    }

    _getOrUpdateTexture(mediaKey, mediaSource) {
      const gl = this.gl;
      if (!mediaSource || !mediaSource.element) return { tex: this.fallbackTex, aspect: 1.0 };

      const el = mediaSource.element;
      let ready = false;
      let w = 0, h = 0;

      if (mediaSource.kind === 'video' || mediaSource.kind === 'camera' || mediaSource.kind === 'screen') {
        if (el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0) {
          ready = true;
          w = el.videoWidth;
          h = el.videoHeight;
        }
      } else if (mediaSource.kind === 'image') {
        if (el.complete && el.naturalWidth > 0) {
          ready = true;
          w = el.naturalWidth;
          h = el.naturalHeight;
        }
      } else if (mediaSource.kind === 'text' || mediaSource.kind === 'canvas') {
        if (el.width > 0 && el.height > 0) {
          ready = true;
          w = el.width;
          h = el.height;
        }
      }

      if (!ready) return { tex: this.fallbackTex, aspect: 1.0 };

      let entry = this.textures.get(mediaKey);
      if (!entry) {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        entry = { tex, lastStamp: -1, aspect: w / h };
        this.textures.set(mediaKey, entry);
      }

      const needsUpload =
        mediaSource.kind === 'camera' ||
        mediaSource.kind === 'screen' ||
        (mediaSource.kind === 'video' && (!el.paused || entry.lastStamp !== el.currentTime)) ||
        (mediaSource.kind === 'text' && entry.lastStamp !== mediaSource.version) ||
        (mediaSource.kind === 'image' && (entry.lastStamp !== mediaSource.version || mediaSource.animated));

      if (needsUpload) {
        gl.bindTexture(gl.TEXTURE_2D, entry.tex);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
          entry.aspect = w / h;
          entry.lastStamp = mediaSource.kind === 'video' ? el.currentTime : (mediaSource.version || 1);
        } catch (_) {
          // Cross-origin or transient decode guard
        }
      }

      return { tex: entry.tex, aspect: entry.aspect || 1.0 };
    }

    _buildSurfaceGeometry(surface) {
      const pts = surface.points || [];
      // Returns { data: Float32Array (stride 7: x, y, u, v, bx, by, bz), count, useHomography, invHCol }
      if ((surface.type === 'quad' || surface.type === 'circle' || (surface.type === 'mask' && pts.length === 4)) && pts.length >= 4) {
        const h = MathLib.computeHomography(pts);
        if (h.valid) {
          let minX = 1, minY = 1, maxX = 0, maxY = 0;
          for (let i = 0; i < 4; i++) {
            minX = Math.min(minX, pts[i].x);
            minY = Math.min(minY, pts[i].y);
            maxX = Math.max(maxX, pts[i].x);
            maxY = Math.max(maxY, pts[i].y);
          }
          // Expand slightly for anti-aliased edge while allowing off-canvas overshoot
          minX = Math.max(-2.0, minX - 0.005);
          minY = Math.max(-2.0, minY - 0.005);
          maxX = Math.min(3.0, maxX + 0.005);
          maxY = Math.min(3.0, maxY + 0.005);

          const data = new Float32Array([
            minX, minY, 0, 0, 1, 1, 1,
            maxX, minY, 1, 0, 1, 1, 1,
            maxX, maxY, 1, 1, 1, 1, 1,
            minX, minY, 0, 0, 1, 1, 1,
            maxX, maxY, 1, 1, 1, 1, 1,
            minX, maxY, 0, 1, 1, 1, 1
          ]);
          return { data, count: 6, useHomography: true, invHCol: h.invHCol };
        }
        // Concave quad fallback -> Bilinear 20x20 mesh
        const raw = MathLib.buildMeshTriangles(pts, 2, 2, 20, 20, false);
        const count = raw.length / 4;
        const data = new Float32Array(count * 7);
        for (let i = 0; i < count; i++) {
          data[i * 7 + 0] = raw[i * 4 + 0];
          data[i * 7 + 1] = raw[i * 4 + 1];
          data[i * 7 + 2] = raw[i * 4 + 2];
          data[i * 7 + 3] = raw[i * 4 + 3];
          data[i * 7 + 4] = 1; data[i * 7 + 5] = 1; data[i * 7 + 6] = 1;
        }
        return { data, count, useHomography: false, invHCol: null };
      }

      if (surface.type === 'mesh') {
        const cols = surface.meshCols || 3;
        const rows = surface.meshRows || 3;
        const raw = MathLib.buildMeshTriangles(pts, cols, rows, 24, 24, true);
        const count = raw.length / 4;
        const data = new Float32Array(count * 7);
        for (let i = 0; i < count; i++) {
          data[i * 7 + 0] = raw[i * 4 + 0];
          data[i * 7 + 1] = raw[i * 4 + 1];
          data[i * 7 + 2] = raw[i * 4 + 2];
          data[i * 7 + 3] = raw[i * 4 + 3];
          data[i * 7 + 4] = 1; data[i * 7 + 5] = 1; data[i * 7 + 6] = 1;
        }
        return { data, count, useHomography: false, invHCol: null };
      }

      if (surface.type === 'triangle' && pts.length >= 3) {
        const p0 = pts[0], p1 = pts[1], p2 = pts[2];
        const data = new Float32Array([
          p0.x, p0.y, 0.5, 0.0, 1, 0, 0,
          p1.x, p1.y, 1.0, 1.0, 0, 1, 0,
          p2.x, p2.y, 0.0, 1.0, 0, 0, 1
        ]);
        return { data, count: 3, useHomography: false, invHCol: null };
      }

      // Freeform Polygon Mask
      const tris = MathLib.triangulatePolygon(pts);
      const data = new Float32Array(tris.length * 7);
      for (let i = 0; i < tris.length; i++) {
        data[i * 7 + 0] = tris[i].x;
        data[i * 7 + 1] = tris[i].y;
        data[i * 7 + 2] = tris[i].x;
        data[i * 7 + 3] = tris[i].y;
        data[i * 7 + 4] = 1; data[i * 7 + 5] = 1; data[i * 7 + 6] = 1;
      }
      return { data, count: tris.length, useHomography: false, invHCol: null };
    }

    _setBlendMode(gl, mode) {
      gl.enable(gl.BLEND);
      if (mode === 'additive') {
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        return 1;
      }
      if (mode === 'screen') {
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        return 2;
      }
      if (mode === 'multiply') {
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        return 3;
      }
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      return 0;
    }

    render(state, mediaStore, audioData, options = {}) {
      const gl = this.gl;
      if (!gl || this.contextLost) return;

      const width = Math.max(2, this.canvas.width);
      const height = Math.max(2, this.canvas.height);
      const stageAspect = width / height;
      const nowSec = (performance.now() - this.startTime) * 0.001;

      this._ensureFBO(width, height);

      // Pass 1: Render surfaces to offscreen FBO
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const surfaces = Array.isArray(state.surfaces) ? state.surfaces : [];
      const anySolo = surfaces.some((s) => s.solo && s.visible !== false);

      for (let i = 0; i < surfaces.length; i++) {
        const s = surfaces[i];
        if (s.visible === false) continue;
        if (anySolo && !s.solo && s.type !== 'mask') continue;

        const geom = this._buildSurfaceGeometry(s);
        if (!geom || geom.count === 0) continue;

        let shaderKey = 'solid';
        let mediaTexInfo = { tex: this.fallbackTex, aspect: 1.0 };
        const src = s.source || { kind: 'shader', shader: 'aurora' };

        if (s.type === 'mask') {
          shaderKey = 'media';
        } else if (src.kind === 'shader') {
          shaderKey = FRAG_SHADERS[src.shader] ? src.shader : 'aurora';
        } else if (src.kind === 'solid') {
          shaderKey = 'solid';
        } else if (src.kind === 'media' || src.kind === 'camera' || src.kind === 'screen' || src.kind === 'text') {
          shaderKey = 'media';
          const resolvedKey = src.kind === 'text' ? `text:${s.id}` : (src.mediaId || src.kind);
          const item = mediaStore ? mediaStore.getSource(resolvedKey, s) : null;
          mediaTexInfo = this._getOrUpdateTexture(resolvedKey, item);
        }

        const progObj = this.programs[shaderKey] || this.programs.aurora;
        if (!progObj) continue;

        const u = progObj.uniforms;
        const a = progObj.attribs;
        gl.useProgram(progObj.prog);

        const blendNum = this._setBlendMode(gl, s.type === 'mask' ? 'normal' : (s.blendMode || 'normal'));

        gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
        gl.bufferData(gl.ARRAY_BUFFER, geom.data, gl.DYNAMIC_DRAW);

        const stride = 7 * 4;
        if (a.a_pos !== undefined && a.a_pos >= 0) {
          gl.enableVertexAttribArray(a.a_pos);
          gl.vertexAttribPointer(a.a_pos, 2, gl.FLOAT, false, stride, 0);
        }
        if (a.a_uv !== undefined && a.a_uv >= 0) {
          gl.enableVertexAttribArray(a.a_uv);
          gl.vertexAttribPointer(a.a_uv, 2, gl.FLOAT, false, stride, 8);
        }
        if (a.a_bary !== undefined && a.a_bary >= 0) {
          gl.enableVertexAttribArray(a.a_bary);
          gl.vertexAttribPointer(a.a_bary, 3, gl.FLOAT, false, stride, 16);
        }

        const shapeNum = s.type === 'mask' ? 3 : s.type === 'triangle' ? 1 : s.type === 'circle' ? 2 : 0;
        const fx = s.fx || {};
        const feather = s.feather || {};
        const uvTx = s.uvTransform || {};
        const colors = src.colors || ['#5cf2ff', '#7c6cff', '#ff5cc8'];

        if (u.u_useHomography) gl.uniform1f(u.u_useHomography, geom.useHomography ? 1.0 : 0.0);
        if (u.u_invH && geom.invHCol) gl.uniformMatrix3fv(u.u_invH, false, geom.invHCol);
        if (u.u_shapeType) gl.uniform1i(u.u_shapeType, shapeNum);
        if (u.u_time) gl.uniform1f(u.u_time, nowSec);
        if (u.u_resolution) gl.uniform2f(u.u_resolution, width, height);
        if (u.u_feather) gl.uniform4f(u.u_feather, feather.left || 0, feather.right || 0, feather.top || 0, feather.bottom || 0);
        if (u.u_cornerRadius) gl.uniform1f(u.u_cornerRadius, s.cornerRadius || 0);
        if (u.u_opacity) gl.uniform1f(u.u_opacity, s.opacity !== undefined ? s.opacity : 1.0);
        if (u.u_brightness) gl.uniform1f(u.u_brightness, fx.brightness || 0);
        if (u.u_contrast) gl.uniform1f(u.u_contrast, fx.contrast !== undefined ? fx.contrast : 1.0);
        if (u.u_saturation) gl.uniform1f(u.u_saturation, fx.saturation !== undefined ? fx.saturation : 1.0);
        if (u.u_hue) gl.uniform1f(u.u_hue, ((fx.hue || 0) * Math.PI) / 180);
        if (u.u_gamma) gl.uniform1f(u.u_gamma, fx.gamma !== undefined ? fx.gamma : 1.0);
        if (u.u_invert) gl.uniform1f(u.u_invert, fx.invert ? 1.0 : 0.0);
        if (u.u_blendMode) gl.uniform1f(u.u_blendMode, blendNum);
        if (u.u_uvTransform) {
          gl.uniform4f(
            u.u_uvTransform,
            uvTx.panX || 0,
            uvTx.panY || 0,
            uvTx.zoom !== undefined ? uvTx.zoom : 1.0,
            ((uvTx.rotation || 0) * Math.PI) / 180
          );
        }
        if (u.u_uvFlip) gl.uniform2f(u.u_uvFlip, uvTx.flipX ? -1.0 : 1.0, uvTx.flipY ? -1.0 : 1.0);
        const fitNum = uvTx.fit === 'cover' ? 1.0 : uvTx.fit === 'contain' ? 2.0 : 0.0;
        if (u.u_fitMode) gl.uniform1f(u.u_fitMode, fitNum);
        if (u.u_mediaAspect) gl.uniform1f(u.u_mediaAspect, mediaTexInfo.aspect || 1.0);
        if (u.u_surfaceAspect) gl.uniform1f(u.u_surfaceAspect, MathLib.estimateSurfaceAspect(s, stageAspect));

        const cA = hexToVec3(colors[0]);
        const cB = hexToVec3(colors[1]);
        const cC = hexToVec3(colors[2]);
        if (u.u_colorA) gl.uniform3f(u.u_colorA, cA[0], cA[1], cA[2]);
        if (u.u_colorB) gl.uniform3f(u.u_colorB, cB[0], cB[1], cB[2]);
        if (u.u_colorC) gl.uniform3f(u.u_colorC, cC[0], cC[1], cC[2]);
        if (u.u_speed) gl.uniform1f(u.u_speed, src.speed !== undefined ? src.speed : 1.0);
        if (u.u_intensity) gl.uniform1f(u.u_intensity, src.intensity !== undefined ? src.intensity : 0.8);

        if (u.u_audioLevel) gl.uniform1f(u.u_audioLevel, audioData ? audioData.level : 0);
        if (u.u_audioBass) gl.uniform1f(u.u_audioBass, audioData ? audioData.bass : 0);
        if (u.u_audioTreble) gl.uniform1f(u.u_audioTreble, audioData ? audioData.treble : 0);
        if (u.u_audioReact) gl.uniform1f(u.u_audioReact, s.audioReactive ? 1.0 : 0.0);
        if (u.u_isMaskPreview) gl.uniform1f(u.u_isMaskPreview, options.isStudioPreview ? 1.0 : 0.0);

        if (u.u_tex) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, mediaTexInfo.tex);
          gl.uniform1i(u.u_tex, 0);
        }

        gl.drawArrays(gl.TRIANGLES, 0, geom.count);

        if (a.a_pos !== undefined && a.a_pos >= 0) gl.disableVertexAttribArray(a.a_pos);
        if (a.a_uv !== undefined && a.a_uv >= 0) gl.disableVertexAttribArray(a.a_uv);
        if (a.a_bary !== undefined && a.a_bary >= 0) gl.disableVertexAttribArray(a.a_bary);
      }

      // Pass 2: Global Projector Calibration & Flip/Overscan Pass to Screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, width, height);
      gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      if (this.postProgram) {
        const p = this.postProgram;
        const u = p.uniforms;
        const a = p.attribs;
        const cal = state.calibration || {};

        gl.useProgram(p.prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.postVbo);
        if (a.a_pos !== undefined && a.a_pos >= 0) {
          gl.enableVertexAttribArray(a.a_pos);
          gl.vertexAttribPointer(a.a_pos, 2, gl.FLOAT, false, 0, 0);
        }

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.fboTex);
        if (u.u_sceneTex) gl.uniform1i(u.u_sceneTex, 0);
        if (u.u_resolution) gl.uniform2f(u.u_resolution, width, height);
        if (u.u_flipX) gl.uniform1f(u.u_flipX, cal.flipX ? 1.0 : 0.0);
        if (u.u_flipY) gl.uniform1f(u.u_flipY, cal.flipY ? 1.0 : 0.0);
        if (u.u_overscan) gl.uniform1f(u.u_overscan, cal.overscan !== undefined ? cal.overscan : 1.0);
        if (u.u_masterBright) gl.uniform1f(u.u_masterBright, cal.brightness || 0.0);
        if (u.u_masterContrast) gl.uniform1f(u.u_masterContrast, cal.contrast !== undefined ? cal.contrast : 1.0);
        if (u.u_masterGamma) gl.uniform1f(u.u_masterGamma, cal.gamma !== undefined ? cal.gamma : 1.0);
        if (u.u_rgbGain) gl.uniform3f(u.u_rgbGain, cal.gainR !== undefined ? cal.gainR : 1.0, cal.gainG !== undefined ? cal.gainG : 1.0, cal.gainB !== undefined ? cal.gainB : 1.0);

        const calibModeMap = { off: 0, grid: 1, focus: 2, white: 3, red: 4, green: 5, blue: 6 };
        const modeInt = calibModeMap[cal.testPattern || 'off'] || 0;
        if (u.u_calibMode) gl.uniform1i(u.u_calibMode, modeInt);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    }
  }

  global.PrismRenderer = PrismRenderer;
})(window);
