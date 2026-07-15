/** Small WebGL2 helper: fullscreen-quad fragment shader passes and ping-pong buffers. */

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

export function createGl(size: number): {
  gl: WebGL2RenderingContext;
  canvas: OffscreenCanvas | HTMLCanvasElement;
} {
  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(size, size)
      : Object.assign(document.createElement('canvas'), { width: size, height: size });

  const gl = (canvas as HTMLCanvasElement).getContext('webgl2', {
    antialias: false,
    preserveDrawingBuffer: true,
    premultipliedAlpha: false,
  }) as WebGL2RenderingContext | null;

  if (!gl) throw new Error('WebGL2 is unavailable — this app needs a Chromium-based browser.');
  return { gl, canvas };
}

export function compile(gl: WebGL2RenderingContext, fragSource: string): WebGLProgram {
  const make = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader compile failed: ${log}`);
    }
    return sh;
  };

  const vs = make(gl.VERTEX_SHADER, VERT);
  const fs = make(gl.FRAGMENT_SHADER, fragSource);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program link failed: ${log}`);
  }
  return prog;
}

/** Binds a unit quad to attribute 0. Call once per context. */
export function bindQuad(gl: WebGL2RenderingContext, prog: WebGLProgram): void {
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
}

export function drawQuad(gl: WebGL2RenderingContext): void {
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export type PingPong = {
  textures: [WebGLTexture, WebGLTexture];
  framebuffers: [WebGLFramebuffer, WebGLFramebuffer];
  /** Index of the texture currently holding the latest state. */
  current: number;
  swap: () => void;
};

/**
 * Two float textures we can bounce between — needed for any iterative simulation
 * (reaction-diffusion) since a shader can't read and write the same texture.
 */
export function createPingPong(
  gl: WebGL2RenderingContext,
  size: number,
  seed?: Float32Array,
): PingPong {
  if (!gl.getExtension('EXT_color_buffer_float')) {
    throw new Error('EXT_color_buffer_float is unavailable — cannot run the simulation engines.');
  }
  gl.getExtension('OES_texture_float_linear');

  const textures: WebGLTexture[] = [];
  const framebuffers: WebGLFramebuffer[] = [];

  for (let i = 0; i < 2; i++) {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      size,
      size,
      0,
      gl.RGBA,
      gl.FLOAT,
      i === 0 ? (seed ?? null) : null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

    textures.push(tex);
    framebuffers.push(fb);
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  const state: PingPong = {
    textures: textures as [WebGLTexture, WebGLTexture],
    framebuffers: framebuffers as [WebGLFramebuffer, WebGLFramebuffer],
    current: 0,
    swap: () => {
      state.current = 1 - state.current;
    },
  };
  return state;
}

export function setUniforms(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
  uniforms: Record<string, number | number[] | Float32Array>,
): void {
  for (const [name, value] of Object.entries(uniforms)) {
    const loc = gl.getUniformLocation(prog, name);
    if (loc === null) continue; // Silently skip — shaders drop unused uniforms.

    if (typeof value === 'number') {
      gl.uniform1f(loc, value);
    } else if (value.length === 2) {
      gl.uniform2fv(loc, value);
    } else if (value.length === 3) {
      gl.uniform3fv(loc, value);
    } else if (value.length === 4) {
      gl.uniform4fv(loc, value);
    } else {
      // Longer arrays are vec3 palettes.
      gl.uniform3fv(loc, value);
    }
  }
}
