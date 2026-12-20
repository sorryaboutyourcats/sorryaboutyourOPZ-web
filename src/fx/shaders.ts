import * as THREE from 'three';

export const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export function createCopyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      varying vec2 vUv;
      void main() {
        gl_FragColor = texture2D(tDiffuse, vUv);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 1. Kino/Tube
export function createTubeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uBleedTaps: { value: 1 },
      uBleedDelta: { value: 0.0 },
      uFringeDelta: { value: 0.0 },
      uScanline: { value: 0.5 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform int uBleedTaps;
      uniform float uBleedDelta;
      uniform float uFringeDelta;
      uniform float uScanline;
      varying vec2 vUv;

      const float PI = 3.14159265359;

      vec3 rgb2yiq(vec3 rgb) {
        rgb = clamp(rgb, 0.0, 1.0);
        return vec3(
          dot(vec3(0.299,  0.587,  0.114), rgb),
          dot(vec3(0.596, -0.274, -0.322), rgb),
          dot(vec3(0.211, -0.523,  0.313), rgb)
        );
      }

      vec3 yiq2rgb(vec3 yiq) {
        vec3 rgb = vec3(
          dot(vec3(1.0,  0.956,  0.621), yiq),
          dot(vec3(1.0, -0.272, -0.647), yiq),
          dot(vec3(1.0, -1.106,  1.703), yiq)
        );
        return clamp(rgb, 0.0, 1.0);
      }

      vec3 sampleYiq(vec2 uv, float du) {
        vec2 suv = vec2(clamp(uv.x + du, 0.0, 1.0), uv.y);
        return rgb2yiq(texture2D(tDiffuse, suv).rgb);
      }

      void main() {
        vec2 uv = vUv;
        vec3 yiq = sampleYiq(uv, 0.0);

        for (int i = 0; i < 32; i++) {
          if (i >= uBleedTaps) break;
          float fi = float(i);
          yiq.y += sampleYiq(uv, -uBleedDelta * fi).y;
          yiq.z += sampleYiq(uv,  uBleedDelta * fi).z;
        }
        yiq.yz /= float(uBleedTaps + 1);

        float y1 = sampleYiq(uv, -uFringeDelta).x;
        float y2 = sampleYiq(uv,  uFringeDelta).x;
        yiq.yz += vec2(y2 - y1);

        float scan = sin(uv.y * 500.0 * PI);
        scan = mix(1.0, (scan + 1.0) * 0.5, uScanline);

        gl_FragColor = vec4(yiq2rgb(yiq * scan), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 2. Kino/Binary (Bayer 2x2 ordered dithering)
export function createBinaryMaterial(bayerTex: THREE.DataTexture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uDitherTex: { value: bayerTex },
      uScale: { value: 1.0 },
      uColor0: { value: new THREE.Color(0x000000) },
      uColor1: { value: new THREE.Color(0xffffff) },
      uOpacity: { value: 1.0 },
      uResolution: { value: new THREE.Vector2(1280, 720) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D uDitherTex;
      uniform float uScale;
      uniform vec3 uColor0;
      uniform vec3 uColor1;
      uniform float uOpacity;
      uniform vec2 uResolution;
      varying vec2 vUv;

      void main() {
        vec4 src = texture2D(tDiffuse, vUv);
        vec2 ditherUv = (vUv * uResolution) / (2.0 * max(1.0, uScale));
        float dither = texture2D(uDitherTex, ditherUv).r + (0.5 / 256.0);

        vec3 lin = pow(clamp(src.rgb, 0.0, 1.0), vec3(2.2));
        float rlum = dot(lin, vec3(0.2126729, 0.7151522, 0.0721750));

        vec3 rgb = rlum < dither ? uColor0 : uColor1;
        gl_FragColor = vec4(mix(src.rgb, rgb, uOpacity), src.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 3. Kino/Bloom (Prefilter, Downsample, Upsample, Final Combine)
export function createBloomPrefilterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uThreshold: { value: 0.5 },
      uCurve: { value: new THREE.Vector3(0.0, 1.0, 0.5) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform float uThreshold;
      uniform vec3 uCurve;
      varying vec2 vUv;

      float brightness(vec3 c) {
        return max(max(c.r, c.g), c.b);
      }

      void main() {
        vec3 m = pow(clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 1.0), vec3(2.2));
        float br = brightness(m);
        float rq = clamp(br - uCurve.x, 0.0, uCurve.y);
        rq = uCurve.z * rq * rq;
        m *= max(rq, br - uThreshold) / max(br, 1e-5);
        gl_FragColor = vec4(m, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

export function createBloomDownsampleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uTexelSize;
      varying vec2 vUv;

      void main() {
        vec4 d = uTexelSize.xyxy * vec4(-1.0, -1.0, 1.0, 1.0);
        vec3 s = texture2D(tDiffuse, vUv + d.xy).rgb;
        s += texture2D(tDiffuse, vUv + d.zy).rgb;
        s += texture2D(tDiffuse, vUv + d.xw).rgb;
        s += texture2D(tDiffuse, vUv + d.zw).rgb;
        gl_FragColor = vec4(s * 0.25, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

export function createBloomUpsampleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      tBaseTex: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 320, 1 / 180) },
      uSampleScale: { value: 1.0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D tBaseTex;
      uniform vec2 uTexelSize;
      uniform float uSampleScale;
      varying vec2 vUv;

      void main() {
        vec4 d = uTexelSize.xyxy * vec4(1.0, 1.0, -1.0, 0.0) * uSampleScale;
        vec3 s = texture2D(tDiffuse, vUv - d.xy).rgb;
        s += texture2D(tDiffuse, vUv - d.wy).rgb * 2.0;
        s += texture2D(tDiffuse, vUv - d.zy).rgb;
        s += texture2D(tDiffuse, vUv + d.zw).rgb * 2.0;
        s += texture2D(tDiffuse, vUv).rgb * 4.0;
        s += texture2D(tDiffuse, vUv + d.xw).rgb * 2.0;
        s += texture2D(tDiffuse, vUv + d.zy).rgb;
        s += texture2D(tDiffuse, vUv + d.wy).rgb * 2.0;
        s += texture2D(tDiffuse, vUv + d.xy).rgb;
        vec3 base = texture2D(tBaseTex, vUv).rgb;
        gl_FragColor = vec4(base + s * (1.0 / 16.0), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

export function createBloomFinalMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      tBaseTex: { value: null },
      uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      uSampleScale: { value: 1.0 },
      uIntensity: { value: 0.5 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D tBaseTex;
      uniform vec2 uTexelSize;
      uniform float uSampleScale;
      uniform float uIntensity;
      varying vec2 vUv;

      void main() {
        vec4 d = uTexelSize.xyxy * vec4(1.0, 1.0, -1.0, 0.0) * uSampleScale;
        vec3 s = texture2D(tDiffuse, vUv - d.xy).rgb;
        s += texture2D(tDiffuse, vUv - d.wy).rgb * 2.0;
        s += texture2D(tDiffuse, vUv - d.zy).rgb;
        s += texture2D(tDiffuse, vUv + d.zw).rgb * 2.0;
        s += texture2D(tDiffuse, vUv).rgb * 4.0;
        s += texture2D(tDiffuse, vUv + d.xw).rgb * 2.0;
        s += texture2D(tDiffuse, vUv + d.zy).rgb;
        s += texture2D(tDiffuse, vUv + d.wy).rgb * 2.0;
        s += texture2D(tDiffuse, vUv + d.xy).rgb;
        vec3 blur = s * (1.0 / 16.0);

        vec4 base = texture2D(tBaseTex, vUv);
        vec3 linBase = pow(clamp(base.rgb, 0.0, 1.0), vec3(2.2));
        vec3 outLin = linBase + blur * uIntensity;
        vec3 outGamma = pow(clamp(outLin, 0.0, 1.0), vec3(1.0 / 2.2));
        gl_FragColor = vec4(outGamma, base.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 4. Kino/AnalogGlitch
export function createAnalogGlitchMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0.0 },
      uScanLineJitter: { value: new THREE.Vector2(0.01, 0.7) },
      uVerticalJump: { value: new THREE.Vector2(0.0, 0.0) },
      uHorizontalShake: { value: 0.0 },
      uColorDrift: { value: new THREE.Vector2(0.0, 0.0) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform vec2 uScanLineJitter;
      uniform vec2 uVerticalJump;
      uniform float uHorizontalShake;
      uniform vec2 uColorDrift;
      varying vec2 vUv;

      float nrand(float x, float y) {
        return fract(sin(dot(vec2(x, y), vec2(12.9898, 78.233))) * 43758.5453);
      }

      void main() {
        float u = vUv.x;
        float v = vUv.y;

        float jitter = nrand(v, uTime) * 2.0 - 1.0;
        jitter *= step(uScanLineJitter.y, abs(jitter)) * uScanLineJitter.x;

        float jump = mix(v, fract(v + uVerticalJump.y), uVerticalJump.x);
        float shake = (nrand(uTime, 2.0) - 0.5) * uHorizontalShake;
        float drift = sin(jump + uColorDrift.y) * uColorDrift.x;

        vec4 src1 = texture2D(tDiffuse, fract(vec2(u + jitter + shake, jump)));
        vec4 src2 = texture2D(tDiffuse, fract(vec2(u + jitter + shake + drift, jump)));

        gl_FragColor = vec4(src1.r, src2.g, src1.b, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 5. Kino/DigitalGlitch
export function createDigitalGlitchMaterial(noiseTex: THREE.DataTexture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uNoiseTex: { value: noiseTex },
      uTrashTex: { value: null },
      uIntensity: { value: 0.122 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D uNoiseTex;
      uniform sampler2D uTrashTex;
      uniform float uIntensity;
      varying vec2 vUv;

      void main() {
        vec4 glitch = texture2D(uNoiseTex, vUv);

        float thresh = 1.001 - uIntensity * 1.001;
        float w_d = step(thresh, pow(glitch.z, 2.5));
        float w_f = step(thresh, pow(glitch.w, 2.5));
        float w_c = step(thresh, pow(glitch.z, 3.5));

        vec2 uv = fract(vUv + glitch.xy * w_d);
        vec4 source = texture2D(tDiffuse, uv);

        vec3 trash = texture2D(uTrashTex, uv).rgb;
        vec3 color = mix(source.rgb, trash, w_f);

        vec3 neg = clamp(color.grb + (1.0 - dot(color, vec3(1.0))) * 0.5, 0.0, 1.0);
        color = mix(color, neg, w_c);

        gl_FragColor = vec4(color, source.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 6. Kino/Mirror
export function createMirrorMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uDivisor: { value: Math.PI },
      uOffset: { value: (45 * Math.PI) / 180 },
      uRoll: { value: 0.0 },
      uSymmetry: { value: 1.0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform float uDivisor;
      uniform float uOffset;
      uniform float uRoll;
      uniform float uSymmetry;
      varying vec2 vUv;

      void main() {
        vec2 sc = vUv - 0.5;
        float phi = atan(sc.y, sc.x);
        float r = sqrt(dot(sc, sc));

        phi += uOffset;
        phi = phi - uDivisor * floor(phi / uDivisor);
        if (uSymmetry > 0.5) {
          phi = min(phi, uDivisor - phi);
        }
        phi += uRoll - uOffset;

        vec2 uv = vec2(cos(phi), sin(phi)) * r + 0.5;
        uv = max(min(uv, 2.0 - uv), -uv);

        gl_FragColor = texture2D(tDiffuse, uv);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 7. Kino/Motion (Frame Blending with 4 history frames)
export function createMotionMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uHist1: { value: null },
      uHist2: { value: null },
      uHist3: { value: null },
      uHist4: { value: null },
      uFrameBlending: { value: 1.0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D uHist1;
      uniform sampler2D uHist2;
      uniform sampler2D uHist3;
      uniform sampler2D uHist4;
      uniform float uFrameBlending;
      varying vec2 vUv;

      void main() {
        vec4 src = texture2D(tDiffuse, vUv);
        float w1 = 0.8 * uFrameBlending;
        float w2 = 0.6 * uFrameBlending;
        float w3 = 0.4 * uFrameBlending;
        float w4 = 0.2 * uFrameBlending;

        vec3 acc = src.rgb;
        acc += texture2D(uHist1, vUv).rgb * w1;
        acc += texture2D(uHist2, vUv).rgb * w2;
        acc += texture2D(uHist3, vUv).rgb * w3;
        acc += texture2D(uHist4, vUv).rgb * w4;
        acc /= (1.0 + w1 + w2 + w3 + w4);

        gl_FragColor = vec4(acc, src.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 8. Kino/Ramp (Overlay blend mode gradient)
export function createRampMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uColor1: { value: new THREE.Color(0x0000ff) },
      uColor2: { value: new THREE.Color(0xff0000) },
      uDirection: { value: new THREE.Vector2(0, 1) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec3 uColor1;
      uniform vec3 uColor2;
      uniform vec2 uDirection;
      varying vec2 vUv;

      void main() {
        vec4 src = texture2D(tDiffuse, vUv);
        vec3 c_a = src.rgb;
        float param = dot(vUv - 0.5, uDirection);
        vec3 c_b = mix(uColor1, uColor2, clamp(param + 0.5, 0.0, 1.0));

        vec3 c_u = c_a * c_b * 2.0;
        vec3 c_d = 1.0 - (1.0 - c_a) * (1.0 - c_b) * 2.0;
        vec3 c_f = mix(c_u, c_d, step(0.5, c_a));

        gl_FragColor = vec4(c_f, src.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 9. Kino/Vignette
export function createVignetteMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uAspect: { value: new THREE.Vector2(16 / 9, 1) },
      uFalloff: { value: 0.427 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uAspect;
      uniform float uFalloff;
      varying vec2 vUv;

      void main() {
        vec2 coord = (vUv - 0.5) * uAspect * 2.0;
        float rf = sqrt(dot(coord, coord)) * uFalloff;
        float rf2_1 = rf * rf + 1.0;
        float e = 1.0 / (rf2_1 * rf2_1);

        vec4 src = texture2D(tDiffuse, vUv);
        gl_FragColor = vec4(src.rgb * e, src.a);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 10. GlitchEffect (Assets/Glitch/GlitchShader.shader)
export function createGlitchEffectMaterial(dispTex: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uDispTex: { value: dispTex },
      uIntensity: { value: 0.0 },
      uColorIntensity: { value: 0.42 },
      uDirection: { value: new THREE.Vector2(1, 0) },
      uFilterRadius: { value: 0.0 },
      uFlipUp: { value: 0.0 },
      uFlipDown: { value: 1.0 },
      uDisplace: { value: 0.0 },
      uScale: { value: 1.0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D uDispTex;
      uniform float uIntensity;
      uniform float uColorIntensity;
      uniform vec2 uDirection;
      uniform float uFilterRadius;
      uniform float uFlipUp;
      uniform float uFlipDown;
      uniform float uDisplace;
      uniform float uScale;
      varying vec2 vUv;

      void main() {
        vec4 normal = texture2D(uDispTex, fract(vUv * uScale));
        vec2 uv = vUv;

        uv.y -= (1.0 - (uv.y + uFlipUp)) * step(uv.y, uFlipUp)
              + (1.0 - (uv.y - uFlipDown)) * step(uFlipDown, uv.y);

        uv.xy += (normal.xy - 0.5) * uDisplace * uIntensity;
        uv = clamp(uv, 0.0, 1.0);

        vec4 color = texture2D(tDiffuse, uv);
        vec2 offset = uDirection * 0.01 * uFilterRadius * uColorIntensity;
        vec4 redcolor = texture2D(tDiffuse, clamp(uv + offset, 0.0, 1.0));
        vec4 greencolor = texture2D(tDiffuse, clamp(uv - offset, 0.0, 1.0));

        float s1 = step(uFilterRadius, -0.001);
        color += vec4(redcolor.r, redcolor.b, redcolor.g, 1.0) * s1;
        color *= 1.0 - 0.5 * s1;

        float s2 = step(0.001, uFilterRadius);
        color += vec4(greencolor.g, greencolor.b, greencolor.r, 1.0) * s2;
        color *= 1.0 - 0.5 * s2;

        gl_FragColor = vec4(color.rgb, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 11. Videolab/Degrade (Pixelate + Color Depth Posterize)
export function createDegradeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uColorDepth: { value: 128.0 },
      uDownsample: { value: 1.0 },
      uResolution: { value: new THREE.Vector2(1280, 720) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform float uColorDepth;
      uniform float uDownsample;
      uniform vec2 uResolution;
      varying vec2 vUv;

      void main() {
        vec2 grid = max(vec2(1.0), floor(uResolution / max(1.0, uDownsample)));
        vec2 uv = (floor(vUv * grid) + 0.5) / grid;
        vec3 src = texture2D(tDiffuse, uv).rgb;
        src = floor(src * uColorDepth) / max(1.0, uColorDepth);
        gl_FragColor = vec4(src, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 12. Kino/AsciiArtFx (GLSL3 exact 32-bit integer bitmap shift)
export function createAsciiMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: {
      tDiffuse: { value: null },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uColor: { value: new THREE.Color(0xffffff) },
      uAlpha: { value: 1.0 },
      uScale: { value: 2.77 },
    },
    vertexShader: /* glsl */ `
      precision highp float;
      out vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      precision highp int;

      uniform sampler2D tDiffuse;
      uniform vec2 uResolution;
      uniform vec3 uColor;
      uniform float uAlpha;
      uniform float uScale;

      in vec2 vUv;
      out vec4 fragColor;

      int character(int n, vec2 p) {
        ivec2 ip = ivec2(floor(p * vec2(4.0, -4.0) + vec2(2.5, 2.5)));
        if (ip.x >= 0 && ip.x <= 4 && ip.y >= 0 && ip.y <= 4) {
          return (n >> (ip.x + 5 * ip.y)) & 1;
        }
        return 0;
      }

      void main() {
        vec2 texel = (1.0 / max(uResolution, vec2(1.0))) * max(0.25, uScale);
        vec2 uv = vUv / texel;
        vec2 sampleUv = clamp(floor(uv / 8.0) * 8.0 * texel, 0.0, 1.0);
        vec3 c = texture(tDiffuse, sampleUv).rgb;

        float gray = (c.r + c.g + c.b) / 3.0;
        int n = 65536;
        if (gray > 0.2) n = 65600;
        if (gray > 0.3) n = 332772;
        if (gray > 0.4) n = 15255086;
        if (gray > 0.5) n = 23385164;
        if (gray > 0.6) n = 15252014;
        if (gray > 0.7) n = 13199452;
        if (gray > 0.8) n = 11512810;

        vec2 p = mod(uv / 4.0, 2.0) - 1.0;
        c *= float(character(n, p));

        vec4 src = texture(tDiffuse, vUv);
        fragColor = mix(src, vec4(c * uColor, 1.0), uAlpha);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 13. Videolab/Halftone
export function createHalftoneMaterial(): THREE.ShaderMaterial {
  const rad = Math.PI / 180;
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uPointSize: { value: 1.0 },
      uFrequency: { value: 46.1 },
      uSines: {
        value: new THREE.Vector3(
          Math.sin(75 * rad),
          Math.sin(45 * rad),
          Math.sin(15 * rad),
        ),
      },
      uCosines: {
        value: new THREE.Vector3(
          Math.cos(75 * rad),
          Math.cos(45 * rad),
          Math.cos(15 * rad),
        ),
      },
      uMono: { value: 0.0 },
      uInvert: { value: 0.0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec2 uResolution;
      uniform float uPointSize;
      uniform float uFrequency;
      uniform vec3 uSines;
      uniform vec3 uCosines;
      uniform float uMono;
      uniform float uInvert;
      varying vec2 vUv;

      float gradLen(float value) {
        return length(vec2(dFdx(value), dFdy(value)));
      }

      vec3 aastep(vec3 threshold, vec3 value) {
        vec3 gl = 0.7 * vec3(gradLen(value.x), gradLen(value.y), gradLen(value.z));
        return smoothstep(threshold - gl, threshold + gl, value);
      }

      void main() {
        // Box downsample approximation matching Halftone.cs (_downSample = true)
        vec2 cell = vec2(4.0) / max(uResolution, vec2(1.0));
        vec3 src = (
          texture2D(tDiffuse, vUv + vec2(-cell.x, -cell.y)).rgb +
          texture2D(tDiffuse, vUv + vec2( cell.x, -cell.y)).rgb +
          texture2D(tDiffuse, vUv + vec2(-cell.x,  cell.y)).rgb +
          texture2D(tDiffuse, vUv + vec2( cell.x,  cell.y)).rgb
        ) * 0.25;

        float lum = dot(src, vec3(0.299, 0.587, 0.114));
        src = mix(src, vec3(lum), uMono);
        src = mix(src, 1.0 - src, uInvert);

        vec2 uv = vUv - 0.5;
        uv.x *= uResolution.x / max(1.0, uResolution.y);

        vec2 xuv = mat2(uCosines.x, uSines.x, -uSines.x, uCosines.x) * uv;
        vec2 yuv = mat2(uCosines.y, uSines.y, -uSines.y, uCosines.y) * uv;
        vec2 zuv = mat2(uCosines.z, uSines.z, -uSines.z, uCosines.z) * uv;

        vec3 uvLen;
        uvLen.x = length(2.0 * fract(uFrequency * xuv) - 1.0);
        uvLen.y = length(2.0 * fract(uFrequency * yuv) - 1.0);
        uvLen.z = length(2.0 * fract(uFrequency * zuv) - 1.0);

        src = aastep(vec3(0.0), sqrt(max(src, vec3(0.0))) * uPointSize - uvLen);
        src = mix(src, vec3(src.r), uMono);
        src = mix(src, 1.0 - src, uInvert);

        gl_FragColor = vec4(src, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 14. Videolab/Photomatic
export function createPhotomaticMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uHsbc: { value: new THREE.Vector4(0, 0.5, 0.5, 0.5) },
      uFx: { value: new THREE.Vector4(0, 0, 0, 1) },
      uColorMask: { value: new THREE.Color(0xffffff) },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform vec4 uHsbc;
      uniform vec4 uFx;
      uniform vec3 uColorMask;
      varying vec2 vUv;

      vec3 applyHue(vec3 aColor, float aHueDeg) {
        float angle = radians(aHueDeg);
        vec3 k = vec3(0.57735, 0.57735, 0.57735);
        float cosAngle = cos(angle);
        return aColor * cosAngle
          + cross(k, aColor) * sin(angle)
          + k * dot(k, aColor) * (1.0 - cosAngle);
      }

      void main() {
        vec2 pivot = vec2(0.5, 0.5);
        vec2 uv = (vUv - pivot) / max(0.001, uFx.w) + pivot;
        uv = mix(uv, 1.0 - uv, uFx.xy);
        vec3 src = texture2D(tDiffuse, uv).rgb;

        float hue = 360.0 * uHsbc.x;
        float saturation = uHsbc.y * 2.0;
        float brightness = uHsbc.z * 2.0 - 1.0;
        float contrast = uHsbc.w * 2.0;

        src = applyHue(src, hue);
        src = (src - 0.5) * contrast + 0.5;
        src = src + brightness;
        vec3 intensity = vec3(dot(src, vec3(0.299, 0.587, 0.114)));
        src = mix(intensity, src, saturation);
        src = mix(src, 1.0 - src, uFx.z);
        src = src * uColorMask;

        gl_FragColor = vec4(clamp(src, 0.0, 1.0), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// 15. OP-Z Tape Track (Ch 11) analog wow/flutter, tracking line & chromatic lag
export function createTapeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uAmount: { value: 0 },
      uSpeed: { value: 1 },
      uFilter: { value: 0.5 },
      uResonance: { value: 0 },
      uLoop: { value: 0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform float uAmount;
      uniform float uSpeed;
      uniform float uFilter;
      uniform float uResonance;
      uniform float uLoop;
      varying vec2 vUv;

      float tapeHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }

      void main() {
        vec2 uv = vUv;

        // Wow & flutter horizontal shear amplified by tape alteration + resonance
        float flutter = sin(uv.y * 18.0 + uTime * (6.0 + abs(uSpeed) * 4.0)) * (0.002 + uResonance * 0.006);
        float headBandPos = fract(uTime * (uSpeed >= 0.0 ? 0.35 : -0.45));
        float bandDist = abs(uv.y - headBandPos);
        float headTear = smoothstep(0.06, 0.0, bandDist) * (0.008 + uResonance * 0.014) * sin(uv.y * 90.0 + uTime * 35.0);
        float loopTear = uLoop * smoothstep(0.03, 0.0, abs(fract(uv.y * 6.0 - uTime * 2.5) - 0.5)) * 0.004;

        float shift = (flutter + headTear + loopTear) * uAmount;
        vec2 suv = vec2(clamp(uv.x + shift, 0.001, 0.999), uv.y);

        // Chromatic tape-head lag
        float ca = (0.0025 + abs(uSpeed - 1.0) * 0.0035 + uResonance * 0.004) * uAmount;
        float r = texture2D(tDiffuse, vec2(clamp(suv.x + ca, 0.001, 0.999), suv.y)).r;
        float g = texture2D(tDiffuse, suv).g;
        float b = texture2D(tDiffuse, vec2(clamp(suv.x - ca, 0.001, 0.999), suv.y)).b;
        vec3 col = vec3(r, g, b);

        // Filter warm/cool analog magnetic coloration
        vec3 warm = vec3(1.06, 0.99, 0.88);
        vec3 cool = vec3(0.86, 0.98, 1.08);
        vec3 tint = mix(warm, cool, clamp(uFilter, 0.0, 1.0));
        col *= mix(vec3(1.0), tint, uAmount * 0.65);

        // Subtle tape head snow & oxide grain
        float grain = (tapeHash(uv * vec2(640.0, 360.0) + fract(uTime * 19.3)) - 0.5) * 0.08 * uAmount;
        float headLine = smoothstep(0.012, 0.0, bandDist) * 0.14 * uAmount;
        col += vec3(grain + headLine);

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}

// Video Trigger overlay compositing pass (runs inside PostProcessPipeline before Punch-In FX)
export function createVideoOverlayMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      tOverlay: { value: null },
      uViewportSize: { value: new THREE.Vector2(1280, 720) },
      uMediaSize: { value: new THREE.Vector2(1280, 720) },
      uOpacity: { value: 1.0 },
      uBlendMode: { value: 0 },
      uFitMode: { value: 0 },
    },
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D tOverlay;
      uniform vec2 uViewportSize;
      uniform vec2 uMediaSize;
      uniform float uOpacity;
      uniform int uBlendMode;
      uniform int uFitMode;
      varying vec2 vUv;

      float blendOverlayCh(float b, float s) {
        return b < 0.5 ? (2.0 * b * s) : (1.0 - 2.0 * (1.0 - b) * (1.0 - s));
      }

      void main() {
        vec3 base = texture2D(tDiffuse, vUv).rgb;
        float viewAspect = uViewportSize.x / max(1.0, uViewportSize.y);
        float mediaAspect = uMediaSize.x / max(1.0, uMediaSize.y);

        vec2 ovUv = vUv;
        if (uFitMode == 0) {
          // cover
          if (viewAspect > mediaAspect) {
            float scale = mediaAspect / viewAspect;
            ovUv.y = (ovUv.y - 0.5) * scale + 0.5;
          } else {
            float scale = viewAspect / mediaAspect;
            ovUv.x = (ovUv.x - 0.5) * scale + 0.5;
          }
        } else if (uFitMode == 1) {
          // contain
          if (viewAspect > mediaAspect) {
            float scale = viewAspect / mediaAspect;
            ovUv.x = (ovUv.x - 0.5) * scale + 0.5;
          } else {
            float scale = mediaAspect / viewAspect;
            ovUv.y = (ovUv.y - 0.5) * scale + 0.5;
          }
        }

        float inside = 1.0;
        if (uFitMode == 1) {
          inside =
            step(0.0, ovUv.x) * step(ovUv.x, 1.0) *
            step(0.0, ovUv.y) * step(ovUv.y, 1.0);
        }

        vec3 src = texture2D(tOverlay, clamp(ovUv, 0.0, 1.0)).rgb;
        vec3 blended = src;
        if (uBlendMode == 1) {
          blended = 1.0 - (1.0 - base) * (1.0 - src);
        } else if (uBlendMode == 2) {
          blended = max(base, src);
        } else if (uBlendMode == 3) {
          blended = vec3(
            blendOverlayCh(base.r, src.r),
            blendOverlayCh(base.g, src.g),
            blendOverlayCh(base.b, src.b)
          );
        } else if (uBlendMode == 4) {
          blended = abs(base - src);
        } else if (uBlendMode == 5) {
          blended = base * src;
        }

        float alpha = clamp(uOpacity, 0.0, 1.0) * inside;
        gl_FragColor = vec4(mix(base, blended, alpha), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
}
