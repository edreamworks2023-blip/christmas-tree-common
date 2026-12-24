import * as THREE from 'three';

const METEOR_VS = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const METEOR_FS = /* glsl */ `
uniform vec3 u_color;
uniform float u_opacity;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float side = (vUv.y - 0.5) * 2.0;
  float along = clamp(vUv.x, 0.0, 1.0);
  float headGlow = exp(-pow((along - 0.94) * 18.0, 2.0)) * exp(-side * side * 5.0);
  float tail = pow(along, 2.3) * smoothstep(0.0, 0.12, along);
  float core = exp(-side * side * (10.5 - 5.5 * along));
  vec3 col = u_color * (tail * core * 0.72 + headGlow * 1.1)
           + vec3(1.0, 0.96, 0.90) * (headGlow * 1.45 + tail * core * 0.35 * pow(along, 4.0));
  fragColor = vec4(col * u_opacity, 1.0);
}
`;

export class ShootingStar {
  constructor(initialDelay = 3.5) {
    this.positions = new Float32Array(12);
    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 1, 0, 1, 1]), 2)
    );
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);

    this.uniforms = {
      u_color: { value: new THREE.Vector3(1.0, 0.9, 0.7) },
      u_opacity: { value: 0 },
    };

    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.uniforms,
      vertexShader: METEOR_VS,
      fragmentShader: METEOR_FS,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;

    this.active = false;
    this.cooldown = initialDelay;
    this.age = 0;
    this.duration = 1.4;
    this.speed = 24;
    this.trailLength = 16;
    this.halfWidth = 0.22;

    this.startPos = new THREE.Vector3();
    this.dir = new THREE.Vector3();
    this._head = new THREE.Vector3();
    this._tail = new THREE.Vector3();
    this._forwardXZ = new THREE.Vector3();
    this._rightXZ = new THREE.Vector3();
    this._viewDir = new THREE.Vector3();
    this._side = new THREE.Vector3();
  }

  _spawn(camera) {
    this._forwardXZ.set(-camera.position.x, 0, -camera.position.z);
    if (this._forwardXZ.lengthSq() < 1e-4) {
      this._forwardXZ.set(0, 0, -1);
    } else {
      this._forwardXZ.normalize();
    }
    this._rightXZ.set(-this._forwardXZ.z, 0, this._forwardXZ.x);

    const distBehind = 26 + Math.random() * 11;
    const sign = Math.random() < 0.5 ? 1 : -1;
    const startSide = sign * (7 + Math.random() * 9);
    const startY = 11.5 + Math.random() * 7.5;

    this.startPos
      .copy(this._forwardXZ)
      .multiplyScalar(distBehind)
      .addScaledVector(this._rightXZ, startSide);
    this.startPos.y = startY;

    const travelSide = -sign * (15 + Math.random() * 11);
    const travelY = -(5.0 + Math.random() * 4.5);
    const travelDepth = (Math.random() - 0.5) * 6;

    this.dir
      .set(0, travelY, 0)
      .addScaledVector(this._rightXZ, travelSide)
      .addScaledVector(this._forwardXZ, travelDepth)
      .normalize();

    this.duration = 1.2 + Math.random() * 0.45;
    this.speed = 21 + Math.random() * 9;
    this.trailLength = 13 + Math.random() * 6;
    this.halfWidth = 0.18 + Math.random() * 0.08;
    this.age = 0;
    this.active = true;
    this.mesh.visible = true;
  }

  update(dt, camera, introProgress, sparkColor) {
    if (introProgress < 0.98) {
      this.mesh.visible = false;
      return;
    }

    if (!this.active) {
      this.cooldown -= dt;
      if (this.cooldown > 0) return;
      this._spawn(camera);
    }

    this.age += dt;
    const p = this.age / this.duration;
    if (p >= 1) {
      this.active = false;
      this.mesh.visible = false;
      this.cooldown = 6.5 + Math.random() * 5.0;
      return;
    }

    const fadeIn = Math.min(1, p / 0.15);
    const fadeOut = 1 - Math.max(0, Math.min(1, (p - 0.65) / 0.35));
    const env = fadeIn * fadeIn * fadeOut * fadeOut;

    if (sparkColor) {
      this.uniforms.u_color.value.copy(sparkColor);
    }
    this.uniforms.u_opacity.value = env * 0.95;

    const travel = this.speed * this.age;
    this._head.copy(this.startPos).addScaledVector(this.dir, travel);
    const len = Math.min(this.trailLength, travel * 0.85 + 0.6);
    this._tail.copy(this._head).addScaledVector(this.dir, -len);

    this._viewDir.subVectors(camera.position, this._head).normalize();
    this._side.crossVectors(this.dir, this._viewDir);
    if (this._side.lengthSq() < 1e-6) {
      this._side.set(0, 1, 0);
    } else {
      this._side.normalize();
    }
    this._side.multiplyScalar(this.halfWidth);

    const a = this.positions;
    a[0] = this._tail.x - this._side.x;
    a[1] = this._tail.y - this._side.y;
    a[2] = this._tail.z - this._side.z;

    a[3] = this._tail.x + this._side.x;
    a[4] = this._tail.y + this._side.y;
    a[5] = this._tail.z + this._side.z;

    a[6] = this._head.x - this._side.x;
    a[7] = this._head.y - this._side.y;
    a[8] = this._head.z - this._side.z;

    a[9] = this._head.x + this._side.x;
    a[10] = this._head.y + this._side.y;
    a[11] = this._head.z + this._side.z;

    this.posAttr.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
