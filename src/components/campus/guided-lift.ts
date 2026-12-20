import * as THREE from 'three'

const DURATION = 7.1
const rgb = { brass: '#b1874e', navy: '#172c43', linen: '#e7dcc8', charcoal: '#3c474a', teal: '#36d6af' }
const smooth = (n: number) => { const x = Math.min(1, Math.max(0, n)); return x * x * (3 - 2 * x) }
const span = (t: number, from: number, until: number) => smooth((t - from) / (until - from))

export function guidedLiftFrame(t: number, from = 0, to = 2) {
  const enters = span(t, .6, 1.72)
  const exits = span(t, 5.9, DURATION)
  const riding = t >= 3.6 && t < 4.8
  return {
    stage: t < .6 ? 'doors-open' : t < 1.72 ? 'entering' : t < 2.33 ? 'reaching'
      : t < 2.84 ? 'pressing' : t < 3.6 ? 'closing' : riding ? 'riding' : t < 5.9 ? 'arrival' : 'exiting',
    open: span(t, 0, .62) * (1 - span(t, 3.05, 3.58)) + span(t, 4.67, 5.34),
    z: 2.8 - 3.36 * enters + 2.85 * exits,
    arm: span(t, 1.73, 2.33) * (1 - span(t, 2.78, 3.1)),
    floor: t >= 4.62 ? to : t >= 3.94 && Math.abs(from - to) === 2 ? 1 : from,
    inside: span(t, 1.19, 1.88) * (1 - span(t, 5.98, 6.6)),
    walking: (t >= .6 && t < 1.72) || t >= 5.9,
    riding,
    done: t >= DURATION,
  }
}

// Solve the rigged fingertip toward the physical button, after each idle frame.
// Positions/rotations are local to the framed avatar, not cursor/click events.
function pressPose(avatar: THREE.Group, target: THREE.Vector3, weight: number) {
  const tip = avatar.getObjectByName('RightHandIndex4')
  const joints = ['RightHand', 'RightForeArm', 'RightArm'].map(name => avatar.getObjectByName(name))
  if (!tip || joints.some(bone => !bone?.parent)) return Infinity
  const chain = joints as THREE.Object3D[]
  const saved = chain.map(joint => joint.quaternion.clone())
  const pivot = new THREE.Vector3(), effector = new THREE.Vector3(), from = new THREE.Vector3()
  const to = new THREE.Vector3(), inverseParent = new THREE.Quaternion(), adjust = new THREE.Quaternion()
  avatar.updateMatrixWorld(true)
  for (let i = 0; i < 13; i++) {
    for (const joint of chain) {
      joint.getWorldPosition(pivot)
      tip.getWorldPosition(effector)
      joint.parent!.getWorldQuaternion(inverseParent).invert()
      from.copy(effector).sub(pivot).applyQuaternion(inverseParent).normalize()
      to.copy(target).sub(pivot).applyQuaternion(inverseParent).normalize()
      adjust.setFromUnitVectors(from, to)
      joint.quaternion.premultiply(adjust)
      joint.updateMatrixWorld(true)
    }
    if (tip.getWorldPosition(effector).distanceToSquared(target) < .00012) break
  }
  for (let i = 0; i < chain.length; i++) {
    chain[i].quaternion.slerp(saved[i], 1 - weight)
  }
  avatar.updateMatrixWorld(true)
  return tip.getWorldPosition(effector).distanceTo(target)
}

export function createGuidedLift(avatar: THREE.Group, aspect: number, from = 0, to = 2) {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#111f2c')
  const camera = new THREE.PerspectiveCamera(aspect < .9 ? 60 : 53, aspect, .05, 30)
  const cabin = new THREE.Group()
  scene.add(cabin, avatar)
  scene.add(new THREE.HemisphereLight('#fff4de', '#6181a1', 1.42))
  const key = new THREE.DirectionalLight('#ffe6c7', 2.2)
  key.position.set(-2, 3, 3)
  scene.add(key)
  const strip = new THREE.PointLight('#ffd199', 14, 9, 2)
  strip.position.set(0, 2.45, -.9)
  scene.add(strip)

  const mats = new Map<string, THREE.MeshStandardMaterial>()
  function mat(color: string) {
    let value = mats.get(color)
    if (!value) {
      value = new THREE.MeshStandardMaterial({ color, roughness: .62, metalness: color === rgb.brass ? .43 : .11 })
      mats.set(color, value)
    }
    return value
  }
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: string) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color))
    m.position.set(x, y, z)
    cabin.add(m)
    return m
  }
  // Navy enamel, ribbed champagne metal, a travertine threshold and warm cove lighting.
  box(0, -.065, .55, 4.9, .13, 7.3, '#c3b8a4')
  box(0, -.046, -.31, 2.84, .09, 3.26, rgb.charcoal)
  for (let i = -6; i <= 6; i++) box(i * .128, .007, 1.28, .006, .008, .15, rgb.brass)
  box(0, 1.39, -1.84, 2.95, 2.78, .13, rgb.navy)
  for (const side of [-1, 1]) {
    box(side * 1.43, 1.39, -.24, .13, 2.78, 3.1, rgb.navy)
    box(side * 1.33, .91, -.64, .095, .059, 2.02, rgb.brass)
    box(side * 1.36, 2.51, -.33, .045, .036, 2.72, rgb.linen)
    box(side * 1.53, 1.34, 1.36, .23, 2.69, .28, rgb.brass)
    box(side * 1.97, 1.34, 1.48, .69, 2.69, .28, '#56514a')
  }
  box(0, 2.71, -.29, 2.93, .12, 3.46, rgb.navy)
  box(0, 2.62, 1.36, 3.24, .15, .28, rgb.brass)
  box(0, .92, -1.73, 2.5, .06, .075, rgb.brass)
  for (let i = -9; i <= 9; i++) box(i * .135, 1.93, -1.75, .025, 1.39, .028, '#405363')

  const doors = [-1, 1].map(sign => {
    const group = new THREE.Group()
    const slab = box(0, 1.3, 0, 1.405, 2.56, .11, '#7c8588')
    const edge = box(sign * -.65, 1.3, .062, .028, 2.54, .027, rgb.brass)
    group.add(slab, edge)
    group.position.z = 1.39
    cabin.add(group)
    return group
  })

  const panelY = 1.42, panelZ = -1.19, panelX = .56
  box(panelX, 1.47, panelZ - .08, .35, .66, .125, '#252d35')
  box(panelX, 1.47, panelZ - .012, .27, .56, .017, '#414c52')
  const chosen = box(panelX, panelY, panelZ + .019, .195, .098, .036, rgb.brass)
  const buttonMat = new THREE.MeshStandardMaterial({ color: rgb.brass, emissive: '#00836c', emissiveIntensity: 0, roughness: .36, metalness: .26 })
  chosen.material = buttonMat
  for (let i = 0; i < 2; i++) box(panelX, panelY - .105 * (i + 1), panelZ + .017, .195, .083, .026, '#69747b')

  const face = (w: number, h: number, x: number, y: number, z: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = 384; canvas.height = 128
    const ctx = canvas.getContext('2d')!
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    const material = new THREE.MeshBasicMaterial({ map: texture })
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), material)
    mesh.position.set(x, y, z)
    cabin.add(mesh)
    return { mesh, texture, material, draw(value: string, lit = false) {
      ctx.fillStyle = lit ? '#063c35' : '#111d29'; ctx.fillRect(0, 0, 384, 128)
      ctx.fillStyle = lit ? '#a3ffe4' : '#ffe5b1'
      ctx.font = 'bold 61px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.direction = 'rtl'
      ctx.fillText(value, 192, 67, 353)
      texture.needsUpdate = true
    } }
  }
  const label = face(.16, .064, panelX, panelY, panelZ + .04)
  const numeral = ['٠','١','٢'][to]
  label.draw(numeral)
  const display = face(.84, .277, 0, 2.24, -1.717)
  const arrivalSign = face(1.59, .24, 0, 2.51, 1.55)
  arrivalSign.draw('مصعد الأكاديمية')
  const collars = [-1, 1].map(sign => box(sign * 1.24, 2.05, -1.69, .096, 1.12, .05, rgb.brass))
  const floorReadouts = ['٠ · البهو', '١ · الشؤون الأكاديمية', '٢ · قاعة الاجتماعات']
  let lastFloor = -1, pressed = false
  const target = new THREE.Vector3(panelX, panelY, panelZ + .045)
  const cameraOutside = new THREE.Vector3(-2.35, 1.83, 4.65)
  const cameraInside = new THREE.Vector3(1.14, 1.59, .89)
  const lookOutside = new THREE.Vector3(0, 1.3, .57)
  const lookInside = new THREE.Vector3(.37, 1.38, -.87)
  const look = new THREE.Vector3()
  return {
    scene, camera,
    frame(t: number, aspectNow: number, renderAvatar: (walking: boolean) => void) {
      const step = guidedLiftFrame(t, from, to)
      for (let i = 0; i < doors.length; i++) doors[i].position.x = (i ? 1 : -1) * (.704 + .788 * step.open)
      avatar.position.set(.145 * span(t, .98, 1.72), 0, step.z)
      avatar.rotation.set(0, Math.PI * (1 - span(t, 5.62, 5.95)), 0)
      renderAvatar(step.walking)
      const contact = step.arm > 0 ? pressPose(avatar, target, step.arm) : Infinity
      if (!pressed && step.stage === 'pressing' && contact < .052) {
        pressed = true
        label.draw(numeral, true)
      }
      chosen.position.z = panelZ + .019 - (contact < .052 ? .019 : 0)
      label.mesh.position.z = chosen.position.z + .022
      buttonMat.emissiveIntensity = pressed ? 1.65 : 0
      if (lastFloor !== step.floor) {
        lastFloor = step.floor
        display.draw(floorReadouts[lastFloor], pressed)
      }
      for (const collar of collars) collar.position.y = step.riding ? 2.1 - ((t - 3.6) * 1.55 % .96) : 2.05
      camera.aspect = aspectNow
      camera.fov = aspectNow < .83 ? 62 : 52
      camera.updateProjectionMatrix()
      camera.position.lerpVectors(cameraOutside, cameraInside, step.inside)
      look.lerpVectors(lookOutside, lookInside, step.inside)
      camera.lookAt(look)
      return { ...step, pressed, contact }
    },
    dispose() {
      avatar.removeFromParent()
      cabin.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
      for (const m of mats.values()) m.dispose()
      for (const f of [label, display, arrivalSign]) { f.texture.dispose(); f.material.dispose() }
      buttonMat.dispose()
    },
  }
}
