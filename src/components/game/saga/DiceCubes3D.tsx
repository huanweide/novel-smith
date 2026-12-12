"use client";

/**
 * 真 3D 骰子（2026-12-05 用户令：「必须是 3D 的」「下载骰子动画效果，整体骰子做好」）
 *
 * 参考开源跑团投骰项目（threejs-dice 等）的做法，用 three.js 渲染两枚立方体骰：
 *   · 投掷：从画外高处抛入骰盘，三轴翻滚 + 抛物线弹跳（弹跳高度逐次衰减）
 *   · 落定：姿态平滑插值到「目标数字面朝上」，保留明显俯视角——
 *     顶面、侧面、正面同时可见，一眼是真立方体
 *   · 数字面用 CanvasTexture 现画：滚动期每拍换字，落定格定结果
 *
 * 纯动画不接物理引擎：跑团必须掷出指定结果，物理模拟落点不可控。
 */

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

const DICE_SIZE = 1.9;
const HALF = DICE_SIZE / 2;
/** 落定姿态：前倾让顶面与侧面可见（俯视约 30°、偏航 ±36°） */
const SETTLE_EULER_A = new THREE.Euler(-0.62, 0.63, 0.06);
const SETTLE_EULER_B = new THREE.Euler(-0.62, -0.63, -0.05);

/** 骰面纹理：米黄底 + 朱红数字（128×128） */
function makeFaceTexture(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; texture: THREE.CanvasTexture } {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { canvas, ctx, texture };
}

function drawFace(ctx: CanvasRenderingContext2D, digit: number) {
  const g = ctx.createLinearGradient(0, 0, 128, 128);
  g.addColorStop(0, "#FDF7E9");
  g.addColorStop(0.62, "#EFE2C6");
  g.addColorStop(1, "#DCC7A2");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = "rgba(155,58,44,0.6)";
  ctx.lineWidth = 6;
  ctx.strokeRect(5, 5, 118, 118);
  ctx.fillStyle = "#8E3528";
  ctx.font = "bold 74px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(digit), 64, 70);
}

interface DieState {
  mesh: THREE.Mesh;
  frontCtx: CanvasRenderingContext2D;
  frontTexture: THREE.CanvasTexture;
  /** 翻滚角速度（rad/s，逐轴） */
  spin: THREE.Vector3;
  /** 弹跳相位 */
  bounceSeed: number;
  /** 漂移基准位 */
  home: THREE.Vector3;
}

export function DiceCubes3D({ rolling, d100 }: { rolling: boolean; d100: number }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rollingRef = useRef(rolling);
  const targetRef = useRef(d100);
  rollingRef.current = rolling;
  targetRef.current = d100;
  /** WebGL 不可用（禁 GPU / 老显卡 / 无头环境）→ 回退 CSS 3D，绝不炸页面 */
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setWebglFailed(true);
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(host.clientWidth || 250, host.clientHeight || 150);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, (host.clientWidth || 250) / (host.clientHeight || 150), 0.1, 50);
    camera.position.set(0, 5.4, 7.6);
    camera.lookAt(0, 0.4, 0);

    scene.add(new THREE.AmbientLight(0xfff4e0, 1.15));
    const key = new THREE.DirectionalLight(0xfff2d8, 2.2);
    key.position.set(3.4, 7.5, 4.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -6;
    key.shadow.camera.right = 6;
    key.shadow.camera.top = 6;
    key.shadow.camera.bottom = -6;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xd8e2e8, 0.55);
    rim.position.set(-4.5, 3.2, -3.5);
    scene.add(rim);

    // 骰盘阴影地面（只接影，不着色——卡片底色就是桌面）
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(5.2, 40),
      new THREE.ShadowMaterial({ opacity: 0.22 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -HALF;
    ground.receiveShadow = true;
    scene.add(ground);

    const dice: DieState[] = [];
    const homes = [new THREE.Vector3(-1.45, HALF, 0), new THREE.Vector3(1.45, HALF, 0)];
    for (let i = 0; i < 2; i++) {
      const front = makeFaceTexture();
      drawFace(front.ctx, (targetRef.current === 100 ? 0 : i === 0 ? Math.floor(targetRef.current / 10) : targetRef.current % 10) || 0);
      // 其余五面：预画一组随机数字（滚动时看起来每一面都有数）
      const sideTextures: Array<{ ctx: CanvasRenderingContext2D; texture: THREE.CanvasTexture }> = [];
      const materials: THREE.MeshStandardMaterial[] = [];
      // 材质顺序：+X, -X, +Y, -Y, +Z(front), -Z
      const faceOrder = ["side", "side", "side", "side", "front", "side"] as const;
      for (const kind of faceOrder) {
        if (kind === "front") {
          materials.push(new THREE.MeshStandardMaterial({ map: front.texture, roughness: 0.42, metalness: 0.04 }));
        } else {
          const s = makeFaceTexture();
          drawFace(s.ctx, 1 + ((i * 5 + sideTextures.length * 3) % 9));
          sideTextures.push(s);
          materials.push(new THREE.MeshStandardMaterial({ map: s.texture, roughness: 0.42, metalness: 0.04 }));
        }
      }
      const geo = new THREE.BoxGeometry(DICE_SIZE, DICE_SIZE, DICE_SIZE);
      const mesh = new THREE.Mesh(geo, materials);
      mesh.castShadow = true;
      mesh.position.copy(homes[i]);
      scene.add(mesh);
      dice.push({
        mesh,
        frontCtx: front.ctx,
        frontTexture: front.texture,
        spin: new THREE.Vector3(10 + i * 2.4, 13 + i * 1.9, 8 + i * 2.8),
        bounceSeed: i * 1.7,
        home: homes[i].clone(),
      });
    }

    // 姿态插值状态
    let settleFrom: THREE.Quaternion[] | null = null;
    let settleClock = 0;
    const SETTLE_DUR = 0.36;
    const settleTargets = [new THREE.Quaternion().setFromEuler(SETTLE_EULER_A), new THREE.Quaternion().setFromEuler(SETTLE_EULER_B)];
    const tmpQ = new THREE.Quaternion();

    let raf = 0;
    let prevT = performance.now();
    let clock = 0;
    let running = true;

    const tick = () => {
      const now = performance.now();
      const dt = Math.min(0.05, (now - prevT) / 1000);
      prevT = now;
      if (rollingRef.current) {
        clock += dt;
        settleFrom = null;
        for (const d of dice) {
          // 翻滚：持续自转
          d.mesh.rotation.x += d.spin.x * dt;
          d.mesh.rotation.y += d.spin.y * dt;
          d.mesh.rotation.z += d.spin.z * dt;
          // 抛物线弹跳：高度逐次衰减（|sin| 峰值递减）——落地快，不拖时间
          const b = Math.abs(Math.sin(clock * 10.5 + d.bounceSeed));
          const decay = Math.exp(-clock * 2.1);
          d.mesh.position.y = HALF + b * 2.5 * decay + 0.25 * decay;
          d.mesh.position.x = d.home.x + Math.sin(clock * 2.3 + d.bounceSeed) * 0.24 * decay;
          d.mesh.position.z = d.home.z + Math.cos(clock * 1.9 + d.bounceSeed) * 0.2 * decay;
        }
      } else {
        // 落定：从当前姿态插值到目标（easeOutBack 轻微回弹）
        if (!settleFrom) {
          settleFrom = dice.map((d) => d.mesh.quaternion.clone());
          settleClock = 0;
        }
        settleClock += dt;
        const t = Math.min(1, settleClock / SETTLE_DUR);
        const k = 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2); // easeOutBack 近似
        for (let i = 0; i < dice.length; i++) {
          tmpQ.copy(settleFrom[i]).slerp(settleTargets[i], Math.min(1, Math.max(0, k)));
          dice[i].mesh.quaternion.copy(tmpQ);
          const y = THREE.MathUtils.lerp(dice[i].mesh.position.y, HALF, Math.min(1, t * 1.6));
          dice[i].mesh.position.y = y;
          dice[i].mesh.position.x = THREE.MathUtils.lerp(dice[i].mesh.position.x, dice[i].home.x, Math.min(1, t * 1.4));
          dice[i].mesh.position.z = THREE.MathUtils.lerp(dice[i].mesh.position.z, dice[i].home.z, Math.min(1, t * 1.4));
        }
        if (t >= 1) {
          // 停帧：姿态已定格，不再请求新帧（画面保留）
          renderer.render(scene, camera);
          running = false;
          return;
        }
      }
      renderer.render(scene, camera);
      if (running) raf = requestAnimationFrame(tick);
    };

    // 滚动期换面字：外层 page.tsx 已有 d100 震荡，这里跟随 rolling 状态变化重绘 front
    let lastRolling = !rolling;
    const faceTimer = window.setInterval(() => {
      if (!rollingRef.current) return;
      const tensDigit = 1 + Math.floor(Math.random() * 9);
      const onesDigit = 1 + Math.floor(Math.random() * 9);
      drawFace(dice[0].frontCtx, tensDigit);
      dice[0].frontTexture.needsUpdate = true;
      drawFace(dice[1].frontCtx, onesDigit);
      dice[1].frontTexture.needsUpdate = true;
    }, 96);

    raf = requestAnimationFrame(tick);

    // rolling 状态翻转时唤醒循环（prop 通过 ref 读取，闭包值不可靠）
    const propWatcher = window.setInterval(() => {
      if (rollingRef.current !== lastRolling) {
        lastRolling = rollingRef.current;
        if (!rollingRef.current) {
          // 由滚动 → 落定：先把最终数字画上
          const n = targetRef.current;
          drawFace(dice[0].frontCtx, n === 100 ? 0 : Math.floor(n / 10));
          dice[0].frontTexture.needsUpdate = true;
          drawFace(dice[1].frontCtx, n === 100 ? 0 : n % 10);
          dice[1].frontTexture.needsUpdate = true;
        }
        if (!running) {
          running = true;
          prevT = performance.now();
          raf = requestAnimationFrame(tick);
        }
      }
    }, 60);

    return () => {
      window.clearInterval(faceTimer);
      window.clearInterval(propWatcher);
      cancelAnimationFrame(raf);
      running = false;
      renderer.dispose();
      for (const d of dice) {
        d.mesh.geometry.dispose();
        for (const m of d.mesh.material as THREE.MeshStandardMaterial[]) {
          m.map?.dispose();
          m.dispose();
        }
      }
      ground.geometry.dispose();
      (ground.material as THREE.Material).dispose();
      host.removeChild(renderer.domElement);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return webglFailed ? (
    <DiceDomDice rolling={rolling} d100={d100} />
  ) : (
    <div className="dice-cubes3d" ref={hostRef} aria-hidden="true">
      <span className="dice-slot-labels">
        <span>十位</span>
        <span>个位</span>
      </span>
    </div>
  );
}

/**
 * CSS 3D 兜底骰（WebGL 不可用时）：真立方体六面 + 抛入翻滚 + 明暗分面，
 * 视觉弱于 three.js 但同样立体，绝不把页面炸掉。
 */
const FACES = ["front", "back", "right", "left", "top", "bottom"] as const;

function diceDigits(d100: number): [number, number] {
  const n = Math.max(0, Math.min(100, Math.round(d100)));
  return n === 100 ? [0, 0] : [Math.floor(n / 10), n % 10];
}

function DiceDomDice({ rolling, d100 }: { rolling: boolean; d100: number }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!rolling) return;
    const t = window.setInterval(() => setTick((v) => v + 1), 90);
    return () => window.clearInterval(t);
  }, [rolling]);
  const [tens, ones] = diceDigits(d100);
  const finalDigits = [tens, ones];
  return (
    <div className={`dice-toss${rolling ? " is-rolling" : " is-settled"}`} aria-hidden="true">
      <span className="dice-tray" />
      {finalDigits.map((finalDigit, dieIndex) => (
        <div key={dieIndex} className={`die ${rolling ? "is-rolling" : "is-settled"} die-${dieIndex}`}>
          {FACES.map((face, faceIndex) => (
            <span key={face} className={`die-face ${face}`}>
              {!rolling && faceIndex === 0 ? finalDigit : (tick * 7 + dieIndex * 5 + faceIndex * 3 + 1) % 10}
            </span>
          ))}
        </div>
      ))}
      <div className="dice-slot-labels">
        <span>十位</span>
        <span>个位</span>
      </div>
    </div>
  );
}
