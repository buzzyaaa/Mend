import { Canvas, colorScheme, reduceMotion, Shader, shadersAvailable, View } from 'nsh'
import { isAvailable, windowState } from 'nsh/desktop'

import { preferences } from '../lib/preferences'

/**
 * 应用背景：蓝调底色 + 缓慢晃动的极光帘幕。
 *
 * 不是一张静态渐变图：三条极光帘幕各自沿 y 轴随时间左右扭动、宽度呼吸、
 * 亮度沿帘幕起伏，彼此相位与速度互质，肉眼不会看出循环。整体由 GPU 单 Pass
 * 绘制，每像素只做几次 sin / exp，没有循环、没有纹理采样、没有 JS 逐帧计算。
 *
 * 性能：`nsh.time` 由宿主原生推进；窗口不可见或系统要求减少动态效果时
 * `paused` 让时钟停住，宿主不再重绘。无 GPU 时降级为静态极光渐变。
 *
 * 这一层挂在应用根视图最底层：卡片、侧栏、导航自带不透明底色，只会从它们
 * 的间隙与页面空白处透出来，不压任何文字；偏好里可整层关闭。
 */
const SOURCE = /* wgsl */ `
struct Uniforms {
  deep: vec4f,
  light: vec4f,
  auroraA: vec4f,
  auroraB: vec4f,
  auroraC: vec4f,
  intensity: f32,
}

// 一条极光帘幕：中心随 y 和时间扭动，亮度沿帘幕有细密起伏，
// 上下两端淡出，所以要看到的是「晃动的光幕」而不是一根固定的柱子。
fn curtain(uv: vec2f, t: f32, base: f32, phase: f32, color: vec3f, intensity: f32) -> vec3f {
  let center = base
    + 0.115 * sin(uv.y * 3.1 + t * 0.23 + phase)
    + 0.055 * sin(uv.y * 7.3 - t * 0.17 + phase * 1.7);
  let width = 0.085 + 0.035 * sin(uv.y * 2.2 + t * 0.11 + phase);
  let d = (uv.x - center) / width;
  let vertical = smoothstep(0.02, 0.34, uv.y) * (1.0 - smoothstep(0.68, 0.98, uv.y));
  let ripple = 0.58
    + 0.36 * sin(uv.y * 21.0 + t * 0.55 + phase * 2.0)
    + 0.14 * sin(uv.y * 46.0 - t * 0.91 + phase);
  let glow = exp(-d * d * 1.6) * vertical * max(ripple, 0.0);
  return color * glow * intensity;
}

fn shade(uv: vec2f) -> vec4f {
  let t = nsh.time;

  // 蓝调底色：左下深 → 右上浅，和主题里的品牌蓝同色系。
  let g = clamp(uv.x * 0.42 + (1.0 - uv.y) * 0.58, 0.0, 1.0);
  var rgb = mix(uniforms.deep.rgb, uniforms.light.rgb, smoothstep(0.0, 1.0, g));

  // 三条帘幕在水平方向拉开，各自的相位与速度互质。
  let a = curtain(uv, t, 0.24, 0.0, uniforms.auroraA.rgb, uniforms.intensity);
  let b = curtain(uv, t, 0.52, 2.1, uniforms.auroraB.rgb, uniforms.intensity * 0.85);
  let c = curtain(uv, t, 0.78, 4.3, uniforms.auroraC.rgb, uniforms.intensity * 0.7);
  rgb += a + b + c;

  // 极光底部的一层薄雾，让帘幕落地而不是硬切。
  let haze = exp(-pow((uv.y - 0.82) * 5.0, 2.0)) * uniforms.intensity * 0.18;
  rgb += uniforms.auroraB.rgb * haze;

  return vec4f(clamp(rgb, vec3f(0.0), vec3f(1.0)), 1.0);
}
`

/** 浅色主题极光要淡（不压文字），深色主题可以浓一些。 */
function palette() {
  return colorScheme() === 'dark'
    ? {
        deep: '#0b1633',
        light: '#1d3566',
        auroraA: '#34d8b0',
        auroraB: '#4d9bff',
        auroraC: '#9b7bff',
        intensity: 0.42,
      }
    : {
        // 白天要亮：底色用亮蓝 → 近白的浅蓝，极光帘幕压淡，
        // 只留轻微的青绿/蓝紫晃动，不压低整体明度。
        deep: '#5a9bf6',
        light: '#eaf4ff',
        auroraA: '#8ff0da',
        auroraB: '#a9c8ff',
        auroraC: '#d2bcff',
        intensity: 0.14,
      }
}

/** 窗口是否在屏幕上（缩到托盘、最小化时为 false）：不可见就别再重绘。 */
function windowVisible(): boolean {
  if (!isAvailable) return true
  return windowState()?.visible ?? true
}

function ShaderBackdrop() {
  return (
    <Shader
      class="absolute inset-0"
      source={SOURCE}
      // 和玻璃同理：colorScheme() 必须在 JSX 绑定里读，主题切换才会换配色。
      uniforms={palette()}
      paused={reduceMotion() || !windowVisible()}
    />
  )
}

/** 无 GPU 时的降级：静态极光渐变，只画一次，不跑动画。 */
function CanvasBackdrop() {
  return (
    <Canvas
      class="absolute inset-0"
      draw={(cx, size) => {
        const { deep, light, auroraA, auroraB, auroraC, intensity } = palette()
        const linear = cx.createLinearGradient(0, size.height, size.width, 0)
        linear.addColorStop(0, deep)
        linear.addColorStop(1, light)
        cx.fillStyle = linear
        cx.fillRect(0, 0, size.width, size.height)

        // 三条竖向柔光带，静态版只保留形态，不做扭动。
        const bands = [
          { x: 0.24, color: auroraA },
          { x: 0.52, color: auroraB },
          { x: 0.78, color: auroraC },
        ]
        for (const band of bands) {
          const x = size.width * band.x
          const radial = cx.createRadialGradient(
            x,
            size.height * 0.42,
            0,
            x,
            size.height * 0.42,
            size.height * 0.52,
          )
          radial.addColorStop(0, band.color)
          radial.addColorStop(1, '#00000000')
          cx.globalAlpha = intensity
          cx.fillStyle = radial
          cx.fillRect(0, 0, size.width, size.height)
        }
        cx.globalAlpha = 1
      }}
    />
  )
}

/** 背景层：挂在应用根视图最底层，不拦截任何点击；偏好关闭时整层不渲染。 */
export function GradientBackground() {
  return (
    <If when={preferences().gradientBackground}>
      <View class="pointer-events-none absolute inset-0">
        <If when={shadersAvailable()} else={<CanvasBackdrop />}>
          <ShaderBackdrop />
        </If>
      </View>
    </If>
  )
}
