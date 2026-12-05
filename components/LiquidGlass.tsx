import {
  createAnimatedValue,
  Easing,
  reduceMotion,
  Shader,
  shadersAvailable,
  signal,
  token,
  View,
} from 'nsh'
import type { JSX, ViewStyle } from 'nsh'

/**
 * Liquid Glass 容器：像系统控件一样浮在内容之上，包住任意子元素。
 *
 * 五层视觉（对应 `LiquidGlass-实现任务说明.md`）：
 *  1. 背景采样 + 模糊：9 点小半径偏移采样 `sample_backdrop`，只做轻微磨砂；
 *  2. 边缘透镜折射：到圆角矩形边界的距离越近，采样点向中心偏移越大；
 *  3. 镜面高光：左上固定一道、鼠标悬停时再叠一道跟随指针的亮斑；
 *  4. 自适应着色：按采样背景亮度微调明暗，采样失败时回退主题底色，不会发黑；
 *  5. 投影与色散：外投影由容器 CSS 阴影提供，边缘加极轻微的蓝紫→暖白偏色。
 *
 * 性能：单 Pass、无循环、无逐帧 JS；shader 不读 `nsh.time` 且 `paused` 恒为 true，
 * 只有 hover 时动画 uniform 变化才触发原生重绘。所有可调参数都是 uniform/props。
 * 无 shader 时降级为半透明底色 + 边框，绝不出现白屏或黑块。
 *
 * 限制：单 Pass 只能做 1–3px 级磨砂；`sample_backdrop` 只读应用内已绘制的 UI，
 * 读不到桌面壁纸或其他应用窗口。
 */
const SOURCE = /* wgsl */ `
struct Uniforms {
  tint: vec4f,
  highlight: vec2f,
  blur: f32,
  refraction: f32,
  tintAlpha: f32,
  alphaMin: f32,
  alphaMax: f32,
  specular: f32,
  adapt: f32,
  radius: f32,
  hover: f32,
}

// 采样一次背景，返回预乘 alpha 的颜色，便于多点平均。
fn tap(uv: vec2f, off: vec2f) -> vec4f {
  let c = sample_backdrop(uv + off / nsh.size);
  return vec4f(c.rgb * c.a, c.a);
}

// 圆角矩形有符号距离：负数在内部，0 是边界。
// radius < 0 时由调用方传 -1，这里取短边的一半，得到胶囊形。
fn sdRound(p: vec2f, half: vec2f, radius: f32) -> f32 {
  let r = select(radius, min(half.x, half.y), radius < 0.0);
  let q = abs(p) - half + vec2f(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2f(0.0))) - r;
}

fn shade(uv: vec2f) -> vec4f {
  let size = nsh.size;
  let p = uv * size - size * 0.5;
  let d = sdRound(p, size * 0.5, uniforms.radius);
  let dist = max(-d, 0.0);

  // 边缘透镜：越靠边偏移越大，采样点向中心挤压，形成玻璃厚度感。
  let edge = 1.0 - smoothstep(0.0, 20.0, dist);
  let dir = normalize(p / (size * 0.5) + vec2f(0.0001, 0.0001));
  let bend = pow(edge, 3.0) * uniforms.refraction;
  let suv = clamp(uv - dir * bend / size, vec2f(0.001), vec2f(0.999));

  // 9 点模糊：中心 + 横竖 + 四角，偏移都在 blur 像素量级。
  let o = uniforms.blur / size;
  var sum = vec4f(0.0);
  sum += tap(suv, vec2f(0.0, 0.0));
  sum += tap(suv, vec2f(o.x, 0.0));
  sum += tap(suv, vec2f(-o.x, 0.0));
  sum += tap(suv, vec2f(0.0, o.y));
  sum += tap(suv, vec2f(0.0, -o.y));
  sum += tap(suv, vec2f(o.x * 0.7, o.y * 0.7));
  sum += tap(suv, vec2f(-o.x * 0.7, o.y * 0.7));
  sum += tap(suv, vec2f(o.x * 0.7, -o.y * 0.7));
  sum += tap(suv, vec2f(-o.x * 0.7, -o.y * 0.7));

  let coverage = clamp(sum.a / 9.0, 0.0, 1.0);
  let bg = sum.rgb / max(sum.a, 0.001);

  // 主题色必须主导：paused 的 shader 采到的是缓存帧，主题切换时采样不会重来，
  // 若让采样色占主导，切回白天就会停在夜间那一帧。tint 是响应式 token，
  // 作为主体色才能保证日夜切换即时生效；采样只做轻微的磨砂质感。
  let lum = dot(bg, vec3f(0.2126, 0.7152, 0.0722));
  let adapted = clamp(bg + vec3f((0.5 - lum) * uniforms.adapt), vec3f(0.0), vec3f(1.0));
  var rgb = mix(uniforms.tint.rgb, adapted, uniforms.tintAlpha * coverage);

  // 玻璃体感：顶部略亮、底部略暗的一层纵向渐变，模拟厚度。
  rgb *= 1.0 - uv.y * 0.10;

  // 高光：左上固定一道，hover 时再叠一道跟随指针的亮斑（位置是动画值）。
  let hp = (uv - uniforms.highlight) * size;
  let glint = exp(-dot(hp, hp) / 900.0);
  let corner = clamp(1.0 - uv.x * 0.7 - uv.y * 0.9, 0.0, 1.0);
  let rim = 1.0 - smoothstep(0.0, 2.2, dist);
  let rimInner = smoothstep(2.2, 6.0, dist) * (1.0 - smoothstep(6.0, 11.0, dist));
  rgb += vec3f(glint * 0.55 * uniforms.hover + 0.14 * corner + rim * 0.85) * uniforms.specular;
  rgb -= vec3f(rimInner * 0.05) * uniforms.specular;

  // 极轻微色散：左上偏蓝紫、右下偏暖白，不做廉价彩虹。
  let cool = vec3f(0.05, 0.03, 0.13) * rim * (1.0 - uv.y);
  let warm = vec3f(0.11, 0.05, -0.02) * rim * uv.y;
  rgb += (cool + warm) * uniforms.specular;

  // 面板默认半透明以透出背景；弹窗通过 alphaMin/alphaMax 提高不透明度，
  // 避免背后的文字直接透出来，同时保留边缘折射与高光的玻璃质感。
  let alpha = mix(uniforms.alphaMin, uniforms.alphaMax, coverage);
  return vec4f(clamp(rgb, vec3f(0.0), vec3f(1.0)), alpha);
}
`

export interface LiquidGlassProps {
  children?: JSX.Element
  class?: string
  /** 容器内联样式（内边距、宽度等），由调用方按统一尺寸令牌传入。 */
  style?: ViewStyle
  /** 圆角半径（点）；传 -1 或省略 capsule 时取短边一半。 */
  radius?: number
  /** 胶囊形（上下半圆）：等价于 radius = -1。 */
  capsule?: boolean
  /** 模糊半径（点），面板建议 1.5–3，弹窗可用 8–12。 */
  blur?: number
  /** 边缘折射强度（点），建议 8–20。 */
  refraction?: number
  /** 底色染色比例，建议 0.12–0.3（越低越透）；弹窗可用 0.9 遮住背景文字。 */
  tintAlpha?: number
  /** 最终 alpha 下限/上限；默认 0.60/0.84，弹窗可提到 0.96/0.99。 */
  alphaMin?: number
  alphaMax?: number
  /** 无 shader 时的降级底色，默认 bg-card/40。 */
  fallbackClass?: string
  /** 高光强度，建议 0.15–0.45。 */
  specular?: number
  /** 自适应明暗强度，0 关闭。 */
  adapt?: number
}

/**
 * 可复用玻璃容器。调用方负责尺寸与形状（如 `rounded-full` / `rounded-xl`），
 * 组件内部只铺一层玻璃并让子元素保持在最上层。
 */
export function LiquidGlass(props: LiquidGlassProps) {
  // 指针位置与 hover 强度用动画值，uniform 变化由平台原生重绘，不跑 JS 逐帧。
  const box = signal({ width: 1, height: 1 })
  const hx = createAnimatedValue(0.25)
  const hy = createAnimatedValue(0.15)
  const hover = createAnimatedValue(0)

  const radius = props.capsule ? -1 : (props.radius ?? 18)

  const pointer = (event: { position: { x: number; y: number } }) => {
    const size = box()
    hx.set(Math.max(0, Math.min(1, event.position.x / Math.max(size.width, 1))))
    hy.set(Math.max(0, Math.min(1, event.position.y / Math.max(size.height, 1))))
  }

  const settle = (value: number) => {
    if (reduceMotion()) {
      hover.set(value)
      return
    }
    void hover.timing(value, {
      duration: value === 1 ? 180 : 240,
      easing: Easing.out(Easing.quad),
    })
  }

  return (
    <View
      class={'relative overflow-hidden shadow-lg ' + (props.class ?? '')}
      style={[{ borderRadius: props.capsule ? 9999 : (props.radius ?? 18) }, props.style]}
      onLayout={(event) => box.set(event.bounds.size)}
      onMouseEnter={() => settle(1)}
      onMouseMove={(event) => pointer(event)}
      onMouseLeave={() => settle(0)}
    >
      <If
        when={shadersAvailable()}
        else={
          <View
            class={`absolute inset-0 border border-border ${props.fallbackClass ?? 'bg-card/40'}`}
          />
        }
      >
        <Shader
          class="pointer-events-none absolute inset-0"
          source={SOURCE}
          uniforms={{
            // token() 是响应式的，但必须在 JSX 绑定里读；放在函数体里只在首次渲染取值，
            // 主题切换后 shader 收不到新的 tint，就会一直停在旧主题的颜色上。
            tint: token('card'),
            highlight: [hx, hy],
            hover,
            blur: props.blur ?? 2.2,
            refraction: props.refraction ?? 14,
            tintAlpha: props.tintAlpha ?? 0.18,
            alphaMin: props.alphaMin ?? 0.6,
            alphaMax: props.alphaMax ?? 0.84,
            specular: props.specular ?? 0.28,
            adapt: props.adapt ?? 0.06,
            radius,
          }}
          paused
        />
      </If>
      {props.children}
    </View>
  )
}
