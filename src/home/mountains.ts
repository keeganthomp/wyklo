// Only time and scroll progress change between frames. Distant ridges move more
// slowly than the foreground, and the fine ripples settle as the chart arrives.
const vertex = `
  attribute vec4 point;
  attribute vec2 ink;
  uniform vec3 screen;
  uniform float time, scroll;
  varying vec2 center;
  varying float radius, opacity;
  void main() {
    float x = point.x, z = point.z;
    float phase = 15.0 * x + 7.0 * z;
    float flow = sin(phase - time * .56);
    float ripple = sin(phase * 2.3 + 5.0 * z - time * .92);
    float side = smoothstep(.02, .35, abs(x - .5));
    float motion = smoothstep(0.0, 1.8, time) * (.14 + .86 * side) * (1.0 - .84 * scroll);
    float y = mix(point.y, point.w, scroll);
    y += motion * (.032 * flow + .012 * ripple);
    x += motion * (.004 + .014 * z) * cos(phase - time * .45) *
         smoothstep(0.0, .06, min(x, 1.0 - x));
    center = vec2(x, 1.0 - y) * screen.xy;
    radius = ink.x * screen.z * .5;
    opacity = ink.y * (1.0 + motion * .12 * ripple);
    gl_Position = vec4(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
    gl_PointSize = ceil(radius * 2.0) + 2.0;
  }`

// Subpixel coverage keeps the smallest grains from flickering as they travel.
const fragment = `
  precision highp float;
  varying vec2 center;
  varying float radius, opacity;
  void main() {
    vec2 d = abs(gl_FragCoord.xy - center);
    vec2 coverage = clamp(radius + .5 - d, 0.0, min(1.0, 2.0 * radius));
    gl_FragColor = vec4(.894, .898, .929, coverage.x * coverage.y * opacity);
  }`

export async function mountains(
  still: HTMLCanvasElement,
  meshFor: typeof import('./terrain.ts').terrainMesh,
  motion: MediaQueryList,
  prepared?: import('./terrain.ts').Landscape,
) {
  const hero = still.parentElement!
  const canvas = still.cloneNode() as HTMLCanvasElement
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'low-power',
  })
  if (!gl || !motion.matches) return
  const program = gl.createProgram()!
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
  gl.useProgram(program)
  gl.clearColor(8 / 255, 8 / 255, 9 / 255, 1)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  for (const [name, size, offset] of [
    ['point', 4, 0],
    ['ink', 2, 16],
  ] as const) {
    const loc = gl.getAttribLocation(program, name)
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 24, offset)
  }
  const screen = gl.getUniformLocation(program, 'screen')
  const clock = gl.getUniformLocation(program, 'time')
  const progress = gl.getUniformLocation(program, 'scroll')
  let count = 0,
    elapsed = 0,
    previous = 0,
    scroll = 0,
    distance = 1,
    frame = 0
  let visible = true
  const draw = (now: number) => {
    const dt = previous ? Math.max(0, Math.min(64, now - previous)) : 0
    previous = now
    elapsed += dt
    const target = Math.min(1, Math.max(0, scrollY / distance))
    scroll += (target - scroll) * (dt ? 1 - Math.exp(-dt / 105) : 1)
    gl.uniform1f(clock, elapsed / 1000)
    gl.uniform1f(progress, scroll)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.POINTS, 0, count)
    frame = requestAnimationFrame(draw)
  }
  function sync() {
    cancelAnimationFrame(frame)
    previous = 0
    if (count && visible && !hero.inert && !document.hidden) draw(performance.now())
  }
  // Submit the first WebGL frame separately from shader warmup.
  await new Promise(requestAnimationFrame)
  if (!motion.matches || gl.isContextLost()) return
  let job: AbortController | undefined
  const measure = async (width: number, height: number) => {
    job?.abort()
    if (!width || !height) return
    job = new AbortController()
    const { signal } = job
    const mesh =
      prepared && width === prepared.width && height === prepared.height
        ? prepared.mesh
        : await meshFor(width, height, signal)
    prepared = undefined
    if (signal.aborted || !mesh) return
    distance = hero.offsetHeight * 0.78
    const ratio = Math.min(devicePixelRatio, 2)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.uniform3f(screen, canvas.width, canvas.height, ratio)
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW)
    count = mesh.length / 6
    sync()
  }
  const resize = new ResizeObserver(([entry]) =>
    measure(entry.contentRect.width, entry.contentRect.height),
  )
  const view = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    sync()
  })
  // Expanding the chart makes the hero inert, even if it's still in the viewport.
  const cover = new MutationObserver(sync)
  function stop() {
    job?.abort()
    count = 0
    cancelAnimationFrame(frame)
    resize.disconnect()
    view.disconnect()
    cover.disconnect()
    document.removeEventListener('visibilitychange', sync)
    motion.removeEventListener('change', stop)
    canvas.replaceWith(still)
  }
  canvas.addEventListener('webglcontextlost', stop, { once: true })
  motion.addEventListener('change', stop)
  document.addEventListener('visibilitychange', sync)
  still.replaceWith(canvas)
  cover.observe(hero, { attributeFilter: ['inert'] })
  resize.observe(canvas)
  view.observe(canvas)
}
