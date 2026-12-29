(() => {
    'use strict';

    // =========================================================================
    // CONSTANTES E CONFIGURAÇÃO GLOBAL
    // =========================================================================
    const STORAGE_BEST_KEY = 'pink_monster_best_score_v2';
    const STORAGE_MUTE_KEY = 'pink_monster_muted_v2';

    const GRAVITY = 1550;
    const MAX_FALL_SPEED = 860;
    const COYOTE_TIME = 0.11;      // ~110 ms após sair da borda
    const JUMP_BUFFER_TIME = 0.11; // ~110 ms antes de tocar o chão
    const FIXED_DT_CAP = 0.05;

    const PLAYER_DEFAULTS = {
        w: 30,
        h: 38,
        speed: 280,
        accelGround: 2600,
        decelGround: 2400,
        accelAir: 1650,
        decelAir: 420,
        jumpVel: -595,
        jumpCutMult: 0.48,
        attackDuration: 0.24,
        attackCooldown: 0.16,
        invulnDuration: 1.35,
        maxHp: 5,
        startHp: 4,
    };

    const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
    const lerp = (a, b, t) => a + (b - a) * t;
    const rectsOverlap = (a, b) =>
        a.x < b.x + b.w &&
        a.x + a.w > b.x &&
        a.y < b.y + b.h &&
        a.y + a.h > b.y;

    function safeStorageGet(key, fallback) {
        try {
            const val = localStorage.getItem(key);
            return val === null ? fallback : val;
        } catch {
            return fallback;
        }
    }

    function safeStorageSet(key, value) {
        try {
            localStorage.setItem(key, value);
        } catch {
            // Ignora erro de quota ou modo privado
        }
    }

    // =========================================================================
    // CARREGAMENTO DE SPRITES E FLASH BRANCO
    // =========================================================================
    const assets = {};
    const flashCanvas = document.createElement('canvas');
    const flashCtx = flashCanvas.getContext('2d');

    function loadImage(key, src) {
        const entry = { img: new Image(), loaded: false };
        entry.img.onload = () => { entry.loaded = true; };
        entry.img.src = src;
        assets[key] = entry;
    }

    loadImage('idle', 'Pink_Monster.png');               // 32x32 (1 frame)
    loadImage('walk', 'Pink_Monster_Walk_6.png');        // 192x32 (6 frames)
    loadImage('jump', 'Pink_Monster_Jump_8.png');        // 256x32 (8 frames)
    loadImage('attack', 'Pink_Monster_Attack1_4.png');   // 128x32 (4 frames)
    loadImage('death', 'Pink_Monster_Death_8.png');      // 256x32 (8 frames)
    loadImage('enemy', 'Rock1.png');                     // 8x8
    loadImage('tile', 'Rock2.png');                      // 16x16
    loadImage('bg', 'cenario.jpg');                      // 4167x4167
    loadImage('coin', 'coin1_16x16.png');                // 240x16 (15 frames)
    loadImage('chest', 'pngwing.com.png');               // 750x750

    // Desenha recorte de spritesheet com suporte a espelhamento, squash/stretch e flash branco
    function drawSpriteFrame(ctx, entry, frameCount, frameIdx, dx, dy, dw, dh, flipX, whiteFlash, tintColor) {
        if (!entry || !entry.loaded) return false;
        const img = entry.img;
        const sw = img.width / frameCount;
        const sh = img.height;
        const idx = clamp(Math.floor(frameIdx), 0, frameCount - 1);
        const sx = idx * sw;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(dx + dw * 0.5, dy + dh * 0.5);
        if (flipX) ctx.scale(-1, 1);

        if (whiteFlash) {
            const cw = Math.max(1, Math.ceil(sw));
            const ch = Math.max(1, Math.ceil(sh));
            if (flashCanvas.width !== cw || flashCanvas.height !== ch) {
                flashCanvas.width = cw;
                flashCanvas.height = ch;
            }
            flashCtx.clearRect(0, 0, cw, ch);
            flashCtx.imageSmoothingEnabled = false;
            flashCtx.globalCompositeOperation = 'source-over';
            flashCtx.drawImage(img, sx, 0, sw, sh, 0, 0, cw, ch);
            flashCtx.globalCompositeOperation = 'source-in';
            flashCtx.fillStyle = '#ffffff';
            flashCtx.fillRect(0, 0, cw, ch);
            ctx.drawImage(flashCanvas, 0, 0, cw, ch, -dw * 0.5, -dh * 0.5, dw, dh);
        } else if (tintColor) {
            const cw = Math.max(1, Math.ceil(sw));
            const ch = Math.max(1, Math.ceil(sh));
            if (flashCanvas.width !== cw || flashCanvas.height !== ch) {
                flashCanvas.width = cw;
                flashCanvas.height = ch;
            }
            flashCtx.clearRect(0, 0, cw, ch);
            flashCtx.imageSmoothingEnabled = false;
            flashCtx.globalCompositeOperation = 'source-over';
            flashCtx.drawImage(img, sx, 0, sw, sh, 0, 0, cw, ch);
            flashCtx.globalCompositeOperation = 'source-atop';
            flashCtx.fillStyle = tintColor;
            flashCtx.fillRect(0, 0, cw, ch);
            ctx.drawImage(flashCanvas, 0, 0, cw, ch, -dw * 0.5, -dh * 0.5, dw, dh);
        } else {
            ctx.drawImage(img, sx, 0, sw, sh, -dw * 0.5, -dh * 0.5, dw, dh);
        }

        ctx.restore();
        return true;
    }

    // =========================================================================
    // MOTOR DE ÁUDIO HÍBRIDO (ASSETS ORIGINAIS + WEB AUDIO API PROCEDURAL)
    // =========================================================================
    class AudioEngine {
        constructor() {
            this.muted = safeStorageGet(STORAGE_MUTE_KEY, '0') === '1';
            this.ctx = null;
            this.unlocked = false;
            this.noiseBuffer = null;

            this.music = new Audio('Quem leu se fudeu.mp3');
            this.music.loop = true;
            this.music.volume = 0.28;
            this.music.preload = 'auto';

            this.sfxFiles = {
                coin: new Audio('moeda.wav'),
                punch: new Audio('soco.wav'),
                gameover: new Audio('gameover.wav'),
            };
            this.sfxFiles.coin.volume = 0.42;
            this.sfxFiles.punch.volume = 0.48;
            this.sfxFiles.gameover.volume = 0.55;
        }

        unlock() {
            if (!this.ctx) {
                const AC = window.AudioContext || window.webkitAudioContext;
                if (AC) {
                    this.ctx = new AC();
                    this._createNoiseBuffer();
                }
            }
            if (this.ctx && this.ctx.state === 'suspended') {
                this.ctx.resume().catch(() => {});
            }
            if (!this.unlocked) {
                this.unlocked = true;
                Object.values(this.sfxFiles).forEach((el) => {
                    el.muted = true;
                    const p = el.play();
                    if (p && p.then) {
                        p.then(() => {
                            el.pause();
                            el.currentTime = 0;
                            el.muted = this.muted;
                        }).catch(() => {
                            el.muted = this.muted;
                        });
                    } else {
                        el.muted = this.muted;
                    }
                });
            }
        }

        _createNoiseBuffer() {
            if (!this.ctx) return;
            const len = Math.floor(this.ctx.sampleRate * 0.25);
            const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
            const data = buf.getChannelData(0);
            for (let i = 0; i < len; i++) {
                data[i] = Math.random() * 2 - 1;
            }
            this.noiseBuffer = buf;
        }

        setMuted(next) {
            this.muted = next;
            safeStorageSet(STORAGE_MUTE_KEY, next ? '1' : '0');
            this.music.muted = next;
            Object.values(this.sfxFiles).forEach((el) => { el.muted = next; });
            if (next) {
                this.music.pause();
            }
        }

        toggleMute(isPlaying) {
            this.setMuted(!this.muted);
            if (!this.muted && isPlaying) {
                this.playMusic();
            }
            return this.muted;
        }

        playMusic() {
            if (this.muted) return;
            this.music.muted = false;
            const p = this.music.play();
            if (p && p.catch) p.catch(() => {});
        }

        pauseMusic() {
            this.music.pause();
        }

        restartMusic() {
            this.music.currentTime = 0;
            this.playMusic();
        }

        _playFile(name, rate = 1) {
            if (this.muted || !this.sfxFiles[name]) return;
            const el = this.sfxFiles[name];
            el.muted = false;
            el.currentTime = 0;
            try { el.playbackRate = rate; } catch {}
            el.play().catch(() => {});
        }

        playCoin(combo = 0) {
            this._playFile('coin', clamp(1 + combo * 0.04, 1, 1.35));
        }

        playGameOver() {
            this.pauseMusic();
            this._playFile('gameover', 1);
        }

        playSwing() {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(280, t);
            osc.frequency.exponentialRampToValueAtTime(110, t + 0.09);
            gain.gain.setValueAtTime(0.14, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.095);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.1);
        }

        // Impacto com pitch dinâmico conforme combo atual
        playHit(combo = 1, isKill = false) {
            const pitch = clamp(0.94 + Math.min(combo, 12) * 0.075, 0.94, 1.85);
            this._playFile('punch', pitch);
            if (this.muted || !this.ctx) return;

            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = isKill ? 'sawtooth' : 'square';
            osc.frequency.setValueAtTime(190 * pitch, t);
            osc.frequency.exponentialRampToValueAtTime(65 * pitch, t + (isKill ? 0.14 : 0.08));
            gain.gain.setValueAtTime(isKill ? 0.18 : 0.12, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + (isKill ? 0.15 : 0.085));
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + (isKill ? 0.16 : 0.09));

            if (this.noiseBuffer) {
                const src = this.ctx.createBufferSource();
                src.buffer = this.noiseBuffer;
                const filter = this.ctx.createBiquadFilter();
                filter.type = 'bandpass';
                filter.frequency.setValueAtTime(900 * pitch, t);
                const ng = this.ctx.createGain();
                ng.gain.setValueAtTime(isKill ? 0.2 : 0.11, t);
                ng.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
                src.connect(filter).connect(ng).connect(this.ctx.destination);
                src.start(t);
                src.stop(t + 0.09);
            }
        }

        playJump() {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(220, t);
            osc.frequency.exponentialRampToValueAtTime(520, t + 0.13);
            gain.gain.setValueAtTime(0.14, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.15);
        }

        playLand(strength = 1) {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(125, t);
            osc.frequency.exponentialRampToValueAtTime(48, t + 0.08);
            gain.gain.setValueAtTime(clamp(0.08 * strength, 0.03, 0.14), t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.09);
        }

        playPlayerHurt() {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(260, t);
            osc.frequency.exponentialRampToValueAtTime(70, t + 0.24);
            gain.gain.setValueAtTime(0.2, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.27);
        }

        playAlert() {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'square';
            osc.frequency.setValueAtTime(640, t);
            osc.frequency.setValueAtTime(860, t + 0.045);
            gain.gain.setValueAtTime(0.05, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.12);
        }

        playShoot() {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(480, t);
            osc.frequency.exponentialRampToValueAtTime(160, t + 0.14);
            gain.gain.setValueAtTime(0.09, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.16);
        }

        playBossSlam() {
            if (this.muted || !this.ctx) return;
            const t = this.ctx.currentTime;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(135, t);
            osc.frequency.exponentialRampToValueAtTime(32, t + 0.34);
            gain.gain.setValueAtTime(0.28, t);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
            osc.connect(gain).connect(this.ctx.destination);
            osc.start(t);
            osc.stop(t + 0.38);
            if (this.noiseBuffer) {
                const src = this.ctx.createBufferSource();
                src.buffer = this.noiseBuffer;
                const f = this.ctx.createBiquadFilter();
                f.type = 'lowpass';
                f.frequency.setValueAtTime(460, t);
                const ng = this.ctx.createGain();
                ng.gain.setValueAtTime(0.22, t);
                ng.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
                src.connect(f).connect(ng).connect(this.ctx.destination);
                src.start(t);
                src.stop(t + 0.26);
            }
        }

        playPickup(kind) {
            if (this.muted || !this.ctx) return;
            const notes =
                kind === 'heart' ? [523.25, 659.25, 783.99] :
                kind === 'star' ? [587.33, 783.99, 1046.5, 1318.5] :
                [440, 554.37, 659.25];
            const t = this.ctx.currentTime;
            notes.forEach((freq, i) => {
                const osc = this.ctx.createOscillator();
                const gain = this.ctx.createGain();
                osc.type = 'triangle';
                const start = t + i * 0.055;
                osc.frequency.setValueAtTime(freq, start);
                gain.gain.setValueAtTime(0.12, start);
                gain.gain.exponentialRampToValueAtTime(0.001, start + 0.2);
                osc.connect(gain).connect(this.ctx.destination);
                osc.start(start);
                osc.stop(start + 0.22);
            });
        }

        playStageClear() {
            if (this.muted || !this.ctx) return;
            const notes = [523.25, 659.25, 783.99, 1046.5];
            const t = this.ctx.currentTime;
            notes.forEach((freq, i) => {
                const osc = this.ctx.createOscillator();
                const gain = this.ctx.createGain();
                osc.type = 'triangle';
                const start = t + i * 0.095;
                osc.frequency.setValueAtTime(freq, start);
                gain.gain.setValueAtTime(0.16, start);
                gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);
                osc.connect(gain).connect(this.ctx.destination);
                osc.start(start);
                osc.stop(start + 0.44);
            });
        }
    }

    // =========================================================================
    // GERENCIADOR DE INPUT (MULTI-TOUCH VIA POINTER EVENTS + TECLADO)
    // =========================================================================
    class InputManager {
        constructor(audio, callbacks) {
            this.audio = audio;
            this.callbacks = callbacks;

            this.keys = new Set();
            this.activePointers = new Map(); // pointerId -> action
            this.buttons = new Map();        // action -> Element

            this.jumpJustPressed = false;
            this.attackJustPressed = false;
            this.prevJump = false;
            this.prevAttack = false;

            document.querySelectorAll('.ctrl-btn[data-action]').forEach((btn) => {
                this.buttons.set(btn.dataset.action, btn);
            });

            this._bindKeyboard();
            this._bindPointerControls();
        }

        _bindKeyboard() {
            window.addEventListener('keydown', (e) => {
                this.audio.unlock();
                const code = e.code;
                if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code)) {
                    e.preventDefault();
                }

                if (!e.repeat) {
                    if (code === 'KeyP' || code === 'Escape') {
                        this.callbacks.onPauseToggle();
                        return;
                    }
                    if (code === 'KeyM') {
                        this.callbacks.onMuteToggle();
                        return;
                    }
                    if (code === 'Enter' || code === 'Space') {
                        if (this.callbacks.onQuickConfirm(code)) return;
                    }
                }
                this.keys.add(code);
            }, { passive: false });

            window.addEventListener('keyup', (e) => {
                this.keys.delete(e.code);
            });

            window.addEventListener('blur', () => {
                this.keys.clear();
                this.activePointers.clear();
                this._syncButtonVisuals();
            });
        }

        _actionAtPoint(clientX, clientY) {
            const el = document.elementFromPoint(clientX, clientY);
            const btn = el ? el.closest('.ctrl-btn[data-action]') : null;
            return btn ? btn.dataset.action : null;
        }

        _bindPointerControls() {
            const controls = document.getElementById('touchControls');
            if (!controls) return;

            const handleDown = (e) => {
                const action = this._actionAtPoint(e.clientX, e.clientY);
                if (!action) return;
                e.preventDefault();
                this.audio.unlock();
                this.activePointers.set(e.pointerId, action);
                this._syncButtonVisuals();
            };

            const handleMove = (e) => {
                if (!this.activePointers.has(e.pointerId)) return;
                e.preventDefault();
                // Permite deslizar o polegar entre esquerda/direita suavemente
                const nextAction = this._actionAtPoint(e.clientX, e.clientY);
                const prevAction = this.activePointers.get(e.pointerId);
                if (nextAction !== prevAction) {
                    if (nextAction) {
                        this.activePointers.set(e.pointerId, nextAction);
                    } else {
                        this.activePointers.delete(e.pointerId);
                    }
                    this._syncButtonVisuals();
                }
            };

            const handleUp = (e) => {
                if (this.activePointers.has(e.pointerId)) {
                    e.preventDefault();
                    this.activePointers.delete(e.pointerId);
                    this._syncButtonVisuals();
                }
            };

            controls.addEventListener('pointerdown', handleDown, { passive: false });
            window.addEventListener('pointermove', handleMove, { passive: false });
            window.addEventListener('pointerup', handleUp, { passive: false });
            window.addEventListener('pointercancel', handleUp, { passive: false });
            controls.addEventListener('contextmenu', (e) => e.preventDefault());
        }

        _syncButtonVisuals() {
            const pressed = new Set(this.activePointers.values());
            this.buttons.forEach((btn, action) => {
                btn.classList.toggle('pressed', pressed.has(action));
            });
        }

        isActionHeld(action) {
            for (const a of this.activePointers.values()) {
                if (a === action) return true;
            }
            if (action === 'left') return this.keys.has('ArrowLeft') || this.keys.has('KeyA');
            if (action === 'right') return this.keys.has('ArrowRight') || this.keys.has('KeyD');
            if (action === 'jump') return this.keys.has('Space') || this.keys.has('ArrowUp') || this.keys.has('KeyW');
            if (action === 'attack') {
                return this.keys.has('KeyZ') || this.keys.has('KeyX') || this.keys.has('KeyJ') || this.keys.has('KeyK');
            }
            return false;
        }

        sampleFrame() {
            const j = this.isActionHeld('jump');
            const a = this.isActionHeld('attack');
            this.jumpJustPressed = j && !this.prevJump;
            this.attackJustPressed = a && !this.prevAttack;
            this.prevJump = j;
            this.prevAttack = a;
        }

        resetEdges() {
            this.jumpJustPressed = false;
            this.attackJustPressed = false;
            this.prevJump = this.isActionHeld('jump');
            this.prevAttack = this.isActionHeld('attack');
        }

        clearTouch() {
            this.activePointers.clear();
            this._syncButtonVisuals();
        }
    }

    // =========================================================================
    // SISTEMA DE PARTÍCULAS E TEXTOS FLUTUANTES
    // =========================================================================
    class ParticleSystem {
        constructor() {
            this.items = [];
            this.texts = [];
        }

        clear() {
            this.items.length = 0;
            this.texts.length = 0;
        }

        spawnDust(x, y, count = 6, spreadX = 90) {
            for (let i = 0; i < count; i++) {
                this.items.push({
                    x: x + (Math.random() - 0.5) * 16,
                    y: y + (Math.random() - 0.5) * 4,
                    vx: (Math.random() - 0.5) * spreadX,
                    vy: -20 - Math.random() * 55,
                    size: 3 + Math.random() * 5,
                    color: i % 2 === 0 ? 'rgba(235, 245, 232, 0.85)' : 'rgba(182, 204, 178, 0.72)',
                    life: 0.25 + Math.random() * 0.22,
                    maxLife: 0.47,
                    gravity: 90,
                    shape: 'circle',
                });
            }
        }

        spawnHitSparks(x, y, dir = 1, isHeavy = false) {
            const count = isHeavy ? 14 : 9;
            const palette = ['#ff69b4', '#ffd6f0', '#ffffff', '#ffd166'];
            for (let i = 0; i < count; i++) {
                const angle = (Math.random() - 0.5) * 1.9 + (dir < 0 ? Math.PI : 0);
                const spd = 120 + Math.random() * (isHeavy ? 280 : 210);
                this.items.push({
                    x,
                    y,
                    vx: Math.cos(angle) * spd,
                    vy: Math.sin(angle) * spd - 40,
                    size: 2.5 + Math.random() * (isHeavy ? 4.5 : 3.5),
                    color: palette[i % palette.length],
                    life: 0.2 + Math.random() * 0.22,
                    maxLife: 0.42,
                    gravity: 280,
                    shape: 'diamond',
                });
            }
        }

        spawnExplosion(x, y, colorA = '#8d99ae', colorB = '#ff69b4', count = 18) {
            for (let i = 0; i < count; i++) {
                const angle = Math.random() * Math.PI * 2;
                const spd = 90 + Math.random() * 250;
                this.items.push({
                    x,
                    y,
                    vx: Math.cos(angle) * spd,
                    vy: Math.sin(angle) * spd - 110,
                    size: 3.5 + Math.random() * 6,
                    color: i % 3 === 0 ? colorB : colorA,
                    life: 0.38 + Math.random() * 0.36,
                    maxLife: 0.74,
                    gravity: 720,
                    shape: i % 2 === 0 ? 'rect' : 'circle',
                });
            }
        }

        spawnSparkles(x, y, color = '#ffd166', count = 10) {
            for (let i = 0; i < count; i++) {
                const angle = (Math.PI * 2 * i) / count + Math.random() * 0.3;
                const spd = 55 + Math.random() * 110;
                this.items.push({
                    x,
                    y,
                    vx: Math.cos(angle) * spd,
                    vy: Math.sin(angle) * spd - 45,
                    size: 2.5 + Math.random() * 3.5,
                    color: i % 2 === 0 ? color : '#ffffff',
                    life: 0.35 + Math.random() * 0.25,
                    maxLife: 0.6,
                    gravity: 160,
                    shape: 'diamond',
                });
            }
        }

        spawnText(x, y, text, color = '#ffd166', scale = 1) {
            this.texts.push({
                x,
                y,
                vy: -68,
                text,
                color,
                scale,
                life: 0.85,
                maxLife: 0.85,
            });
        }

        update(dt) {
            for (let i = this.items.length - 1; i >= 0; i--) {
                const p = this.items[i];
                p.life -= dt;
                if (p.life <= 0) {
                    this.items.splice(i, 1);
                    continue;
                }
                p.vy += p.gravity * dt;
                p.x += p.vx * dt;
                p.y += p.vy * dt;
            }
            for (let i = this.texts.length - 1; i >= 0; i--) {
                const t = this.texts[i];
                t.life -= dt;
                if (t.life <= 0) {
                    this.texts.splice(i, 1);
                    continue;
                }
                t.y += t.vy * dt;
                t.vy *= Math.pow(0.25, dt);
            }
        }

        draw(ctx) {
            for (let i = 0; i < this.items.length; i++) {
                const p = this.items[i];
                const alpha = clamp(p.life / p.maxLife, 0, 1);
                ctx.save();
                ctx.globalAlpha = alpha;
                ctx.fillStyle = p.color;
                if (p.shape === 'circle') {
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
                    ctx.fill();
                } else if (p.shape === 'diamond') {
                    ctx.translate(p.x, p.y);
                    ctx.rotate(Math.PI / 4);
                    const s = p.size * (0.5 + 0.5 * alpha);
                    ctx.fillRect(-s * 0.5, -s * 0.5, s, s);
                } else {
                    const s = p.size;
                    ctx.fillRect(p.x - s * 0.5, p.y - s * 0.5, s, s);
                }
                ctx.restore();
            }

            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            for (let i = 0; i < this.texts.length; i++) {
                const t = this.texts[i];
                const alpha = clamp(t.life / (t.maxLife * 0.5), 0, 1);
                ctx.globalAlpha = alpha;
                ctx.font = `700 ${Math.round(16 * t.scale)}px Fredoka, sans-serif`;
                ctx.strokeStyle = 'rgba(0,0,0,0.8)';
                ctx.lineWidth = 4;
                ctx.strokeText(t.text, t.x, t.y);
                ctx.fillStyle = t.color;
                ctx.fillText(t.text, t.x, t.y);
            }
            ctx.restore();
        }
    }

    // =========================================================================
    // FÁBRICA DE FASES (DISTÂNCIAS DE PULO VERIFICADAS: Δy ≤ 88px, Δx ≤ 155px)
    // =========================================================================
    function createStageData(stageNum) {
        const cycle = (stageNum - 1) % 2;
        const difficulty = 1 + Math.floor((stageNum - 1) / 2) * 0.25;
        const groundY = 440;

        if (cycle === 0) {
            const worldWidth = 2760;
            const bossArenaX = 2040;
            const platforms = [
                // Chão principal com fossos curtos e seguros
                { x: 0, y: groundY, w: 680, h: 180, kind: 'ground' },
                { x: 785, y: groundY, w: 580, h: 180, kind: 'ground' },
                { x: 1470, y: groundY, w: 460, h: 180, kind: 'ground' },
                { x: 2010, y: groundY, w: 780, h: 180, kind: 'ground' },

                // Plataformas elevadas — Setor 1
                { x: 220, y: 360, w: 150, h: 28, kind: 'stone' },
                { x: 430, y: 295, w: 165, h: 28, kind: 'stone' },

                // Ponte elevada sobre fosso 1
                { x: 675, y: 350, w: 115, h: 26, kind: 'stone' },

                // Setor 2 (com plataforma móvel)
                { x: 880, y: 355, w: 160, h: 28, kind: 'stone' },
                { x: 1095, y: 285, w: 130, h: 26, kind: 'moving', moveX: 0, moveY: -55, speed: 1.4, phase: 0 },
                { x: 1270, y: 335, w: 110, h: 26, kind: 'stone' },

                // Setor 3 (pré-checkpoint & subida)
                { x: 1540, y: 355, w: 155, h: 28, kind: 'stone' },
                { x: 1745, y: 295, w: 145, h: 28, kind: 'stone' },
                { x: 1935, y: 385, w: 75, h: 26, kind: 'stone' },

                // Plataformas laterais da arena do Mini-Boss
                { x: 2115, y: 350, w: 135, h: 24, kind: 'stone' },
                { x: 2530, y: 350, w: 135, h: 24, kind: 'stone' },
            ];

            const coins = [];
            const arc = (sx, sy, count, stepX, peakH) => {
                for (let i = 0; i < count; i++) {
                    const t = count > 1 ? i / (count - 1) : 0.5;
                    coins.push({ x: sx + i * stepX, y: sy - Math.sin(t * Math.PI) * peakH, taken: false });
                }
            };
            arc(230, 326, 4, 34, 24);
            arc(448, 258, 4, 36, 18);
            arc(695, 314, 3, 32, 32);
            arc(900, 318, 4, 36, 20);
            arc(1110, 225, 3, 36, 26);
            arc(1560, 318, 4, 36, 22);
            arc(1760, 258, 3, 40, 18);

            const pickups = [
                { x: 505, y: 252, kind: 'star', taken: false },
                { x: 1315, y: 292, kind: 'heart', taken: false },
                { x: 1900, y: 398, kind: 'heart', taken: false },
            ];

            const checkpoints = [
                { x: 1015, y: groundY, active: false },
                { x: 1910, y: groundY, active: false },
            ];

            const enemies = [
                { type: 'walker', x: 350, y: groundY - 38, minX: 250, maxX: 600, hp: 3 },
                { type: 'walker', x: 480, y: 295 - 38, minX: 435, maxX: 560, hp: 2 },
                { type: 'rusher', x: 960, y: groundY - 34, minX: 810, maxX: 1180, hp: 2 },
                { type: 'shooter', x: 1280, y: 335 - 36, minX: 1272, maxX: 1350, hp: 2 },
                { type: 'walker', x: 1620, y: groundY - 38, minX: 1495, maxX: 1790, hp: 3 },
                { type: 'rusher', x: 1790, y: 295 - 34, minX: 1750, maxX: 1855, hp: 2 },
            ];

            const boss = {
                name: stageNum > 1 ? `Rei Pedregulho Nv.${stageNum}` : 'Rei Pedregulho',
                x: 2470,
                y: groundY - 76,
                minX: 2045,
                maxX: 2700,
                groundY,
                hp: Math.round(16 * difficulty),
                difficulty,
            };

            return {
                stageNum,
                name: stageNum > 2 ? `Clareira Esmeralda ${stageNum}` : 'Clareira Esmeralda',
                theme: {
                    skyTop: '#1d3c2b',
                    skyBottom: '#2d5c3b',
                    bgTint: 'rgba(18, 46, 28, 0.42)',
                    mountainFar: '#1b3828',
                    mountainNear: '#152d20',
                    canopy: '#102519',
                    groundTop: '#3e8c4c',
                    groundBody: '#2b3e30',
                    stoneTop: '#5ca361',
                    stoneBody: '#3d4c43',
                    ambientColor: 'rgba(255, 232, 138, 0.58)',
                },
                worldWidth,
                groundY,
                bossArenaX,
                spawn: { x: 90, y: groundY - 46 },
                platforms,
                coins,
                pickups,
                checkpoints,
                enemies,
                boss,
                chest: { x: 2560, y: groundY - 54, w: 54, h: 54, unlocked: false, opened: false },
            };
        }

        // Fase 2: Desfiladeiro Sombrio
        const worldWidth = 2960;
        const bossArenaX = 2220;
        const platforms = [
            { x: 0, y: groundY, w: 560, h: 180, kind: 'ground' },
            { x: 675, y: groundY, w: 460, h: 180, kind: 'ground' },
            { x: 1265, y: groundY, w: 520, h: 180, kind: 'ground' },
            { x: 1910, y: groundY, w: 260, h: 180, kind: 'ground' },
            { x: 2200, y: groundY, w: 780, h: 180, kind: 'ground' },

            { x: 195, y: 360, w: 140, h: 28, kind: 'stone' },
            { x: 380, y: 290, w: 150, h: 28, kind: 'stone' },
            { x: 565, y: 350, w: 110, h: 26, kind: 'moving', moveX: 0, moveY: -50, speed: 1.6, phase: 0.4 },

            { x: 760, y: 345, w: 130, h: 26, kind: 'stone' },
            { x: 950, y: 270, w: 145, h: 26, kind: 'stone' },
            { x: 1120, y: 335, w: 120, h: 26, kind: 'moving', moveX: 70, moveY: 0, speed: 1.25, phase: 0 },

            { x: 1370, y: 355, w: 150, h: 26, kind: 'stone' },
            { x: 1580, y: 285, w: 145, h: 26, kind: 'stone' },
            { x: 1795, y: 350, w: 115, h: 26, kind: 'stone' },

            { x: 2305, y: 345, w: 135, h: 24, kind: 'stone' },
            { x: 2710, y: 345, w: 135, h: 24, kind: 'stone' },
            { x: 2510, y: 280, w: 120, h: 22, kind: 'stone' },
        ];

        const coins = [];
        const arc = (sx, sy, count, stepX, peakH) => {
            for (let i = 0; i < count; i++) {
                const t = count > 1 ? i / (count - 1) : 0.5;
                coins.push({ x: sx + i * stepX, y: sy - Math.sin(t * Math.PI) * peakH, taken: false });
            }
        };
        arc(205, 322, 4, 34, 20);
        arc(395, 252, 4, 34, 24);
        arc(780, 308, 3, 38, 22);
        arc(968, 232, 4, 34, 20);
        arc(1388, 318, 4, 34, 22);
        arc(1598, 248, 4, 34, 24);
        arc(2525, 240, 3, 36, 18);

        const pickups = [
            { x: 1010, y: 228, kind: 'star', taken: false },
            { x: 1645, y: 242, kind: 'heart', taken: false },
            { x: 2050, y: 398, kind: 'heart', taken: false },
        ];

        const checkpoints = [
            { x: 895, y: groundY, active: false },
            { x: 2010, y: groundY, active: false },
        ];

        const enemies = [
            { type: 'rusher', x: 310, y: groundY - 34, minX: 180, maxX: 500, hp: Math.round(2 * difficulty) },
            { type: 'shooter', x: 430, y: 290 - 36, minX: 385, maxX: 495, hp: Math.round(2 * difficulty) },
            { type: 'walker', x: 820, y: groundY - 38, minX: 700, maxX: 1090, hp: Math.round(3 * difficulty) },
            { type: 'rusher', x: 1410, y: groundY - 34, minX: 1290, maxX: 1740, hp: Math.round(2 * difficulty) },
            { type: 'shooter', x: 1640, y: 285 - 36, minX: 1585, maxX: 1690, hp: Math.round(2 * difficulty) },
            { type: 'walker', x: 1960, y: groundY - 38, minX: 1920, maxX: 2120, hp: Math.round(3 * difficulty) },
        ];

        const boss = {
            name: stageNum > 2 ? `Guardião de Obsidiana Nv.${stageNum}` : 'Guardião de Obsidiana',
            x: 2660,
            y: groundY - 80,
            minX: 2235,
            maxX: 2890,
            groundY,
            hp: Math.round(22 * difficulty),
            difficulty,
        };

        return {
            stageNum,
            name: stageNum > 2 ? `Desfiladeiro Sombrio ${stageNum}` : 'Desfiladeiro Sombrio',
            theme: {
                skyTop: '#162531',
                skyBottom: '#213c46',
                bgTint: 'rgba(12, 26, 36, 0.54)',
                mountainFar: '#162933',
                mountainNear: '#102028',
                canopy: '#0c1920',
                groundTop: '#3e7c7d',
                groundBody: '#243038',
                stoneTop: '#569496',
                stoneBody: '#344149',
                ambientColor: 'rgba(125, 224, 240, 0.52)',
            },
            worldWidth,
            groundY,
            bossArenaX,
            spawn: { x: 90, y: groundY - 46 },
            platforms,
            coins,
            pickups,
            checkpoints,
            enemies,
            boss,
            chest: { x: 2740, y: groundY - 54, w: 54, h: 54, unlocked: false, opened: false },
        };
    }

    // =========================================================================
    // MOTOR PRINCIPAL DO JOGO
    // =========================================================================
    class Game {
        constructor() {
            this.canvas = document.getElementById('gameCanvas');
            this.ctx = this.canvas.getContext('2d');

            this.ui = {
                hud: document.getElementById('hud'),
                heartsRow: document.getElementById('heartsRow'),
                stageLabel: document.getElementById('stageLabel'),
                scoreValue: document.getElementById('scoreValue'),
                comboLine: document.getElementById('comboLine'),
                starTimer: document.getElementById('starTimer'),
                starTimerFill: document.getElementById('starTimerFill'),
                bossHud: document.getElementById('bossHud'),
                bossName: document.getElementById('bossName'),
                bossHpText: document.getElementById('bossHpText'),
                bossBarFill: document.getElementById('bossBarFill'),
                touchControls: document.getElementById('touchControls'),
                iconSoundOn: document.getElementById('iconSoundOn'),
                iconSoundOff: document.getElementById('iconSoundOff'),
                menuOverlay: document.getElementById('menuOverlay'),
                menuBest: document.getElementById('menuBest'),
                pauseOverlay: document.getElementById('pauseOverlay'),
                pauseSub: document.getElementById('pauseSub'),
                stageClearOverlay: document.getElementById('stageClearOverlay'),
                clearTitle: document.getElementById('clearTitle'),
                clearSub: document.getElementById('clearSub'),
                clearScore: document.getElementById('clearScore'),
                clearCombo: document.getElementById('clearCombo'),
                clearBest: document.getElementById('clearBest'),
                gameOverOverlay: document.getElementById('gameOverOverlay'),
                newRecordTag: document.getElementById('newRecordTag'),
                overSub: document.getElementById('overSub'),
                overScore: document.getElementById('overScore'),
                overBest: document.getElementById('overBest'),
                overStageCombo: document.getElementById('overStageCombo'),
            };

            this.audio = new AudioEngine();
            this.particles = new ParticleSystem();
            this.input = new InputManager(this.audio, {
                onPauseToggle: () => this.togglePause(),
                onMuteToggle: () => this.toggleMute(),
                onQuickConfirm: (code) => this._handleQuickConfirm(code),
            });

            this.state = 'MENU'; // MENU | PLAYING | PAUSED | DYING | STAGE_CLEAR | GAME_OVER
            this.bestScore = parseInt(safeStorageGet(STORAGE_BEST_KEY, '0'), 10) || 0;
            this.score = 0;
            this.stageNum = 1;
            this.combo = 0;
            this.bestComboRun = 1;
            this.comboTimer = 0;
            this.starBuffTimer = 0;
            this.hitstopTimer = 0;
            this.shakeTime = 0;
            this.shakeIntensity = 0;
            this.globalTime = 0;

            // Dimensões responsivas (DPR)
            this.cssW = 800;
            this.cssH = 600;
            this.viewScale = 1;
            this.viewW = 800;
            this.viewH = 600;

            this.camera = { x: 0, y: 0 };
            this.ambientMotes = this._createAmbientMotes(34);
            this.projectiles = [];
            this.shockwaves = [];
            this.enemies = [];
            this.boss = null;
            this.bossActive = false;
            this.level = null;
            this.respawnPoint = { x: 90, y: 394 };

            this.player = this._createPlayer(90, 394);
            this.lastTime = performance.now();

            this._buildHeartsDom();
            this._bindButtons();
            this._syncMuteIcon();
            this._syncBestDisplays();

            this.loadStage(1, true);
            this._resize();
            window.addEventListener('resize', () => this._resize());
            window.addEventListener('orientationchange', () => setTimeout(() => this._resize(), 120));

            this._raf = requestAnimationFrame((t) => this._loop(t));
        }

        _createAmbientMotes(count) {
            const motes = [];
            for (let i = 0; i < count; i++) {
                motes.push({
                    x: Math.random() * 1400,
                    y: Math.random() * 520,
                    r: 1.4 + Math.random() * 2.2,
                    vx: -8 - Math.random() * 16,
                    phase: Math.random() * Math.PI * 2,
                });
            }
            return motes;
        }

        _createPlayer(x, y) {
            return {
                x,
                y,
                w: PLAYER_DEFAULTS.w,
                h: PLAYER_DEFAULTS.h,
                vx: 0,
                vy: 0,
                facing: 1,
                grounded: false,
                coyoteTimer: 0,
                jumpBufferTimer: 0,
                attacking: false,
                attackTimer: 0,
                attackCooldown: 0,
                attackHitIds: new Set(),
                hp: PLAYER_DEFAULTS.startHp,
                maxHp: PLAYER_DEFAULTS.maxHp,
                invulnTimer: 0,
                flashTimer: 0,
                squashX: 1,
                squashY: 1,
                animTime: 0,
                deathFrame: 0,
                stepDustTimer: 0,
                ridingPlatform: null,
            };
        }

        _buildHeartsDom() {
            this.ui.heartsRow.innerHTML = '';
            this.heartEls = [];
            for (let i = 0; i < PLAYER_DEFAULTS.maxHp; i++) {
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                svg.setAttribute('viewBox', '0 0 24 24');
                svg.setAttribute('class', 'heart-icon');
                svg.innerHTML = '<path fill="#ff4d7d" stroke="#5b0e26" stroke-width="1.4" d="M12 20.5s-7.5-4.7-9.6-9C.6 7.9 2.7 4 6.5 4c2.1 0 3.9 1.1 5.5 3.1C13.6 5.1 15.4 4 17.5 4c3.8 0 5.9 3.9 4.1 7.5-2.1 4.3-9.6 9-9.6 9z"/>';
                this.ui.heartsRow.appendChild(svg);
                this.heartEls.push(svg);
            }
        }

        _bindButtons() {
            const onTap = (id, fn) => {
                const el = document.getElementById(id);
                if (!el) return;
                el.addEventListener('click', () => {
                    this.audio.unlock();
                    fn();
                });
            };

            onTap('btnPlay', () => this.startNewGame());
            onTap('btnPause', () => this.togglePause());
            onTap('btnResume', () => this.togglePause());
            onTap('btnMute', () => this.toggleMute());
            onTap('btnRestartFromPause', () => this.restartCurrentStage());
            onTap('btnMenuFromPause', () => this.goToMenu());
            onTap('btnNextStage', () => this.nextStage());
            onTap('btnMenuFromClear', () => this.goToMenu());
            onTap('btnRetry', () => this.startNewGame());
            onTap('btnMenuFromOver', () => this.goToMenu());
        }

        _handleQuickConfirm(code) {
            if (this.state === 'MENU' && (code === 'Enter' || code === 'Space')) {
                this.startNewGame();
                return true;
            }
            if (this.state === 'GAME_OVER' && code === 'Enter') {
                this.startNewGame();
                return true;
            }
            if (this.state === 'STAGE_CLEAR' && code === 'Enter') {
                this.nextStage();
                return true;
            }
            return false;
        }

        _resize() {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            this.cssW = Math.max(320, window.innerWidth);
            this.cssH = Math.max(320, window.innerHeight);
            this.canvas.width = Math.floor(this.cssW * dpr);
            this.canvas.height = Math.floor(this.cssH * dpr);
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            // Mantém enquadramento generoso tanto em retrato (mobile) quanto em paisagem/desktop
            if (this.cssW < this.cssH) {
                this.viewScale = clamp(Math.min(this.cssW / 470, this.cssH / 640), 0.56, 1.3);
            } else {
                this.viewScale = clamp(Math.min(this.cssW / 860, this.cssH / 480), 0.62, 1.6);
            }
            this.viewW = this.cssW / this.viewScale;
            this.viewH = this.cssH / this.viewScale;
        }

        _syncMuteIcon() {
            const muted = this.audio.muted;
            this.ui.iconSoundOn.classList.toggle('hidden', muted);
            this.ui.iconSoundOff.classList.toggle('hidden', !muted);
        }

        _syncBestDisplays() {
            this.ui.menuBest.textContent = `Recorde: ${this.bestScore} pts`;
        }

        _saveBestScore() {
            if (this.score > this.bestScore) {
                this.bestScore = this.score;
                safeStorageSet(STORAGE_BEST_KEY, String(this.bestScore));
                this._syncBestDisplays();
                return true;
            }
            return false;
        }

        _setOverlays({ menu = false, pause = false, clear = false, over = false, hud = false, touch = false }) {
            this.ui.menuOverlay.classList.toggle('hidden', !menu);
            this.ui.pauseOverlay.classList.toggle('hidden', !pause);
            this.ui.stageClearOverlay.classList.toggle('hidden', !clear);
            this.ui.gameOverOverlay.classList.toggle('hidden', !over);
            this.ui.hud.classList.toggle('hidden', !hud);
            this.ui.touchControls.classList.toggle('hidden', !touch);
        }

        loadStage(num, resetHp = false) {
            this.stageNum = num;
            this.level = createStageData(num);
            this.level.platforms.forEach((p) => {
                p.baseX = p.x;
                p.baseY = p.y;
                p.vx = 0;
                p.vy = 0;
            });

            const hp = resetHp ? PLAYER_DEFAULTS.startHp : Math.min(this.player.maxHp, Math.max(this.player.hp, 3));
            this.respawnPoint = { x: this.level.spawn.x, y: this.level.spawn.y };
            this.player = this._createPlayer(this.respawnPoint.x, this.respawnPoint.y);
            this.player.hp = hp;

            this.enemies = this.level.enemies.map((e, idx) => this._createEnemy(e, idx));
            this.boss = this._createBoss(this.level.boss);
            this.bossActive = false;
            this.projectiles = [];
            this.shockwaves = [];
            this.particles.clear();
            this.hitstopTimer = 0;
            this.shakeTime = 0;
            this.shakeIntensity = 0;
            this.combo = 0;
            this.comboTimer = 0;
            this.starBuffTimer = 0;

            this.camera.x = Math.max(0, this.player.x - this.viewW * 0.35);
            this.camera.y = this.level.groundY - this.viewH * 0.68;
            this.ui.stageLabel.textContent = `Fase ${num} · ${this.level.name.split(' ')[0]}`;
            this.ui.bossHud.classList.remove('visible');
            this._updateHud();
        }

        _createEnemy(def, idx) {
            const isRusher = def.type === 'rusher';
            const isShooter = def.type === 'shooter';
            return {
                id: `e_${idx}`,
                type: def.type,
                x: def.x,
                y: def.y,
                w: isRusher ? 30 : isShooter ? 34 : 36,
                h: isRusher ? 30 : isShooter ? 34 : 36,
                vx: 0,
                vy: 0,
                minX: def.minX,
                maxX: def.maxX,
                facing: -1,
                hp: def.hp,
                maxHp: def.hp,
                state: 'PATROL', // PATROL | ALERT | CHASE | TELEGRAPH | ATTACK | RECOVER | HURT | DEAD
                stateTimer: 0,
                alertCooldown: 0,
                flashTimer: 0,
                animTime: Math.random() * 6,
                speed: isRusher ? 132 : isShooter ? 58 : 78,
                chaseSpeed: isRusher ? 235 : isShooter ? 0 : 122,
                detectRange: isShooter ? 370 : isRusher ? 280 : 230,
                attackRange: isShooter ? 340 : isRusher ? 150 : 95,
                shotFired: false,
            };
        }

        _createBoss(def) {
            return {
                id: 'boss',
                name: def.name,
                x: def.x,
                y: def.y,
                w: 72,
                h: 74,
                vx: 0,
                vy: 0,
                minX: def.minX,
                maxX: def.maxX,
                groundY: def.groundY,
                facing: -1,
                hp: def.hp,
                maxHp: def.hp,
                difficulty: def.difficulty,
                phase: 1,
                state: 'IDLE', // IDLE | TELEGRAPH | DASH | JUMP_SLAM | VOLLEY | RECOVER | DEAD
                stateTimer: 0.9,
                attackPatternIdx: 0,
                slamCount: 0,
                grounded: true,
                flashTimer: 0,
                animTime: 0,
                telegraphKind: 'dash',
                shotsFired: false,
            };
        }

        startNewGame() {
            this.score = 0;
            this.bestComboRun = 1;
            this.loadStage(1, true);
            this.state = 'PLAYING';
            this.input.clearTouch();
            this.input.resetEdges();
            this._setOverlays({ hud: true, touch: true });
            this.audio.restartMusic();
        }

        restartCurrentStage() {
            this.loadStage(this.stageNum, true);
            this.state = 'PLAYING';
            this.input.clearTouch();
            this.input.resetEdges();
            this._setOverlays({ hud: true, touch: true });
            this.audio.playMusic();
        }

        nextStage() {
            this.loadStage(this.stageNum + 1, false);
            this.state = 'PLAYING';
            this.input.clearTouch();
            this.input.resetEdges();
            this._setOverlays({ hud: true, touch: true });
            this.audio.playMusic();
        }

        goToMenu() {
            this.state = 'MENU';
            this.audio.pauseMusic();
            this.input.clearTouch();
            this.loadStage(1, true);
            this._setOverlays({ menu: true });
            this._syncBestDisplays();
        }

        togglePause() {
            if (this.state === 'PLAYING') {
                this.state = 'PAUSED';
                this.audio.pauseMusic();
                this.input.clearTouch();
                this.ui.pauseSub.textContent = `Fase ${this.stageNum} · ${this.level.name}`;
                this._setOverlays({ pause: true, hud: true });
            } else if (this.state === 'PAUSED') {
                this.state = 'PLAYING';
                this.input.resetEdges();
                this._setOverlays({ hud: true, touch: true });
                this.audio.playMusic();
            }
        }

        toggleMute() {
            this.audio.toggleMute(this.state === 'PLAYING');
            this._syncMuteIcon();
        }

        addShake(intensity, duration = 0.16) {
            if (intensity >= this.shakeIntensity || this.shakeTime <= 0) {
                this.shakeIntensity = intensity;
                this.shakeTime = Math.max(this.shakeTime, duration);
            }
        }

        addHitstop(duration) {
            this.hitstopTimer = Math.max(this.hitstopTimer, duration);
        }

        getComboMultiplier() {
            if (this.combo >= 10) return 4;
            if (this.combo >= 6) return 3;
            if (this.combo >= 3) return 2;
            return 1;
        }

        addScore(basePts, x, y, showText = true) {
            const mult = this.getComboMultiplier() * (this.starBuffTimer > 0 ? 2 : 1);
            const total = basePts * mult;
            this.score += total;
            this._saveBestScore();
            if (showText) {
                const label = mult > 1 ? `+${total} (${mult}x)` : `+${total}`;
                this.particles.spawnText(x, y, label, mult >= 3 ? '#ff99d6' : '#ffd166', mult > 1 ? 1.12 : 0.96);
            }
        }

        registerComboHit() {
            this.combo++;
            this.comboTimer = 4.2;
            if (this.combo > this.bestComboRun) this.bestComboRun = this.combo;
            this.ui.comboLine.classList.remove('bump');
            void this.ui.comboLine.offsetWidth;
            this.ui.comboLine.classList.add('bump');
            setTimeout(() => this.ui.comboLine.classList.remove('bump'), 140);
        }

        resetCombo() {
            this.combo = 0;
            this.comboTimer = 0;
        }

        _updateHud() {
            this.heartEls.forEach((el, i) => {
                el.classList.toggle('empty', i >= this.player.hp);
            });
            this.ui.scoreValue.textContent = String(this.score);

            if (this.combo >= 2 && this.comboTimer > 0) {
                const mult = this.getComboMultiplier();
                this.ui.comboLine.textContent = `Combo x${this.combo} · ${mult}x pts`;
                this.ui.comboLine.classList.remove('inactive');
            } else {
                this.ui.comboLine.classList.add('inactive');
            }

            if (this.starBuffTimer > 0) {
                this.ui.starTimer.classList.add('active');
                this.ui.starTimerFill.style.transform = `scaleX(${clamp(this.starBuffTimer / 10, 0, 1)})`;
            } else {
                this.ui.starTimer.classList.remove('active');
            }

            if (this.bossActive && this.boss && this.boss.state !== 'DEAD') {
                this.ui.bossHud.classList.add('visible');
                this.ui.bossName.textContent = this.boss.name;
                this.ui.bossHpText.textContent = `Fase ${this.boss.phase} · ${Math.max(0, this.boss.hp)}/${this.boss.maxHp}`;
                const ratio = clamp(this.boss.hp / this.boss.maxHp, 0, 1);
                this.ui.bossBarFill.style.transform = `scaleX(${ratio})`;
                this.ui.bossBarFill.classList.toggle('enraged', this.boss.phase === 2);
            } else {
                this.ui.bossHud.classList.remove('visible');
            }
        }

        // =====================================================================
        // LOOP PRINCIPAL (60 FPS + DELTA TIME + HITSTOP)
        // =====================================================================
        _loop(now) {
            const rawDt = (now - this.lastTime) / 1000;
            this.lastTime = now;
            const dt = Math.min(FIXED_DT_CAP, Math.max(0, rawDt));

            this.globalTime += dt;
            this.input.sampleFrame();

            if (this.shakeTime > 0) {
                this.shakeTime = Math.max(0, this.shakeTime - dt);
                if (this.shakeTime === 0) this.shakeIntensity = 0;
            }

            if (this.state === 'MENU') {
                this._updateMenuAmbient(dt);
            } else if (this.state === 'PLAYING') {
                if (this.hitstopTimer > 0) {
                    // Hitstop: pausa física do mundo enquanto mantém tremor e partículas sutis
                    this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
                    this.particles.update(dt * 0.25);
                } else {
                    this._updateWorld(dt);
                }
                this._updateHud();
            } else if (this.state === 'DYING') {
                this.particles.update(dt);
                this.player.deathFrame += dt * 7.5;
                if (this.player.deathFrame >= 8) {
                    this._finishGameOver();
                }
            } else if (this.state === 'STAGE_CLEAR') {
                this.particles.update(dt);
            }

            this._render();
            this._raf = requestAnimationFrame((t) => this._loop(t));
        }

        _updateMenuAmbient(dt) {
            this.player.animTime += dt;
            this.camera.x = 60 + Math.sin(this.globalTime * 0.25) * 90;
            this.camera.y = this.level.groundY - this.viewH * 0.68;
            this._updateAmbientMotes(dt);
        }

        _updateAmbientMotes(dt) {
            for (const m of this.ambientMotes) {
                m.x += m.vx * dt;
                m.y += Math.sin(this.globalTime * 1.4 + m.phase) * 14 * dt;
                if (m.x < -30) {
                    m.x = this.viewW + 40;
                    m.y = Math.random() * (this.level.groundY + 40);
                }
            }
        }

        _updateWorld(dt) {
            if (this.comboTimer > 0) {
                this.comboTimer -= dt;
                if (this.comboTimer <= 0) this.combo = 0;
            }
            if (this.starBuffTimer > 0) {
                this.starBuffTimer = Math.max(0, this.starBuffTimer - dt);
            }

            this._updateMovingPlatforms(dt);
            this._updatePlayer(dt);
            this._updateEnemies(dt);
            this._updateBoss(dt);
            this._updateProjectiles(dt);
            this._updateShockwaves(dt);
            this._updateCollectiblesAndCheckpoints(dt);
            this.particles.update(dt);
            this._updateAmbientMotes(dt);
            this._updateCamera(dt);
        }

        _updateMovingPlatforms(dt) {
            for (const p of this.level.platforms) {
                if (p.kind !== 'moving') continue;
                const prevX = p.x;
                const prevY = p.y;
                const wave = Math.sin(this.globalTime * p.speed + (p.phase || 0)) * 0.5 + 0.5;
                p.x = p.baseX + (p.moveX || 0) * wave;
                p.y = p.baseY + (p.moveY || 0) * wave;
                p.vx = dt > 0 ? (p.x - prevX) / dt : 0;
                p.vy = dt > 0 ? (p.y - prevY) / dt : 0;
            }
        }

        _updatePlayer(dt) {
            const p = this.player;
            p.animTime += dt;
            if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);
            if (p.flashTimer > 0) p.flashTimer = Math.max(0, p.flashTimer - dt);
            if (p.attackCooldown > 0) p.attackCooldown = Math.max(0, p.attackCooldown - dt);

            // Acompanha plataforma móvel
            if (p.grounded && p.ridingPlatform && p.ridingPlatform.kind === 'moving') {
                p.x += p.ridingPlatform.vx * dt;
                p.y += p.ridingPlatform.vy * dt;
            }

            // Coyote Time e Jump Buffer
            if (p.grounded) p.coyoteTimer = COYOTE_TIME;
            else p.coyoteTimer = Math.max(0, p.coyoteTimer - dt);

            if (this.input.jumpJustPressed) p.jumpBufferTimer = JUMP_BUFFER_TIME;
            else p.jumpBufferTimer = Math.max(0, p.jumpBufferTimer - dt);

            // Movimento horizontal suave
            const moveDir = (this.input.isActionHeld('right') ? 1 : 0) - (this.input.isActionHeld('left') ? 1 : 0);
            const targetVx = moveDir * PLAYER_DEFAULTS.speed;
            const accel = p.grounded
                ? (moveDir !== 0 ? PLAYER_DEFAULTS.accelGround : PLAYER_DEFAULTS.decelGround)
                : (moveDir !== 0 ? PLAYER_DEFAULTS.accelAir : PLAYER_DEFAULTS.decelAir);

            if (p.vx < targetVx) p.vx = Math.min(targetVx, p.vx + accel * dt);
            else if (p.vx > targetVx) p.vx = Math.max(targetVx, p.vx - accel * dt);

            if (moveDir !== 0 && !p.attacking) p.facing = moveDir;

            // Pulo responsivo via Coyote Time + Jump Buffer
            if (p.jumpBufferTimer > 0 && p.coyoteTimer > 0) {
                p.vy = PLAYER_DEFAULTS.jumpVel;
                p.grounded = false;
                p.coyoteTimer = 0;
                p.jumpBufferTimer = 0;
                p.ridingPlatform = null;
                p.squashX = 0.82;
                p.squashY = 1.2;
                this.particles.spawnDust(p.x + p.w * 0.5, p.y + p.h, 7, 110);
                this.audio.playJump();
            }

            // Altura de pulo variável ao soltar botão cedo
            if (!this.input.isActionHeld('jump') && p.vy < -180) {
                p.vy *= Math.pow(PLAYER_DEFAULTS.jumpCutMult, dt * 8);
            }

            // Ataque corpo a corpo
            if (this.input.attackJustPressed && !p.attacking && p.attackCooldown <= 0) {
                p.attacking = true;
                p.attackTimer = PLAYER_DEFAULTS.attackDuration;
                p.attackHitIds.clear();
                p.squashX = 1.18;
                p.squashY = 0.88;
                // Pequeno avanço no golpe para sensação responsiva
                p.vx += p.facing * 65;
                this.audio.playSwing();
            }

            if (p.attacking) {
                p.attackTimer -= dt;
                this._checkPlayerMeleeHits();
                if (p.attackTimer <= 0) {
                    p.attacking = false;
                    p.attackCooldown = PLAYER_DEFAULTS.attackCooldown;
                }
            }

            // Gravidade
            const wasGrounded = p.grounded;
            const prevVy = p.vy;
            p.vy = Math.min(MAX_FALL_SPEED, p.vy + GRAVITY * dt);

            // Colisão horizontal
            p.x += p.vx * dt;
            const minWorldX = this.bossActive ? this.level.bossArenaX - 24 : 0;
            const maxWorldX = this.level.worldWidth - p.w;
            if (p.x < minWorldX) { p.x = minWorldX; p.vx = 0; }
            if (p.x > maxWorldX) { p.x = maxWorldX; p.vx = 0; }

            for (const plat of this.level.platforms) {
                if (rectsOverlap(p, plat)) {
                    if (p.vx > 0 && p.x + p.w - p.vx * dt <= plat.x + 8) {
                        p.x = plat.x - p.w;
                        p.vx = 0;
                    } else if (p.vx < 0 && p.x - p.vx * dt >= plat.x + plat.w - 8) {
                        p.x = plat.x + plat.w;
                        p.vx = 0;
                    }
                }
            }

            // Colisão vertical
            p.grounded = false;
            p.ridingPlatform = null;
            p.y += p.vy * dt;

            for (const plat of this.level.platforms) {
                if (rectsOverlap(p, plat)) {
                    if (p.vy >= 0 && p.y + p.h - p.vy * dt <= plat.y + 18) {
                        p.y = plat.y - p.h;
                        p.vy = 0;
                        p.grounded = true;
                        p.ridingPlatform = plat;
                    } else if (p.vy < 0 && p.y - p.vy * dt >= plat.y + plat.h - 14) {
                        p.y = plat.y + plat.h;
                        p.vy = 0;
                    }
                }
            }

            // Feedback de aterrissagem
            if (!wasGrounded && p.grounded && prevVy > 130) {
                const impact = clamp(prevVy / 650, 0.35, 1.3);
                p.squashX = 1 + 0.24 * impact;
                p.squashY = 1 - 0.2 * impact;
                this.particles.spawnDust(p.x + p.w * 0.5, p.y + p.h, 8, 130);
                this.audio.playLand(impact);
            }

            // Poeira sutil ao correr
            if (p.grounded && Math.abs(p.vx) > 150) {
                p.stepDustTimer -= dt;
                if (p.stepDustTimer <= 0) {
                    p.stepDustTimer = 0.17;
                    this.particles.spawnDust(p.x + p.w * 0.5 - p.facing * 8, p.y + p.h, 2, 40);
                }
            }

            // Retorno suave do squash & stretch
            p.squashX = lerp(p.squashX, 1, Math.min(1, dt * 14));
            p.squashY = lerp(p.squashY, 1, Math.min(1, dt * 14));

            // Queda em fosso
            if (p.y > this.level.groundY + 230) {
                this._handlePitFall();
            }

            // Ativação da arena do Mini-Boss
            if (!this.bossActive && this.boss && this.boss.state !== 'DEAD' && p.x > this.level.bossArenaX + 60) {
                this.bossActive = true;
                this.addShake(6, 0.25);
                this.audio.playAlert();
                this.particles.spawnText(this.boss.x + this.boss.w * 0.5, this.boss.y - 18, this.boss.name, '#ff90b3', 1.15);
            }
        }

        _getAttackHitbox() {
            const p = this.player;
            const rangeW = 48;
            const rangeH = 42;
            const x = p.facing > 0 ? p.x + p.w - 6 : p.x - rangeW + 6;
            const y = p.y - 2;
            return { x, y, w: rangeW, h: rangeH };
        }

        _checkPlayerMeleeHits() {
            const p = this.player;
            const hitbox = this._getAttackHitbox();

            // Rebater projéteis inimigos
            for (let i = this.projectiles.length - 1; i >= 0; i--) {
                const proj = this.projectiles[i];
                if (proj.fromPlayer) continue;
                const pb = { x: proj.x - proj.r, y: proj.y - proj.r, w: proj.r * 2, h: proj.r * 2 };
                if (rectsOverlap(hitbox, pb)) {
                    proj.fromPlayer = true;
                    proj.vx = p.facing * 420;
                    proj.vy = -25;
                    proj.life = 2.0;
                    this.registerComboHit();
                    this.addHitstop(0.042);
                    this.addShake(4.5, 0.12);
                    this.particles.spawnHitSparks(proj.x, proj.y, p.facing, false);
                    this.audio.playHit(this.combo, false);
                    this.addScore(15, proj.x, proj.y - 14);
                }
            }

            // Inimigos padrão
            for (const e of this.enemies) {
                if (e.state === 'DEAD' || p.attackHitIds.has(e.id)) continue;
                if (rectsOverlap(hitbox, e)) {
                    p.attackHitIds.add(e.id);
                    this._damageEnemy(e, 1, p.facing);
                }
            }

            // Mini-Boss
            if (this.boss && this.boss.state !== 'DEAD' && this.bossActive && !p.attackHitIds.has(this.boss.id)) {
                if (rectsOverlap(hitbox, this.boss)) {
                    p.attackHitIds.add(this.boss.id);
                    this._damageBoss(1, p.facing);
                }
            }
        }

        _damageEnemy(e, dmg, dir) {
            e.hp -= dmg;
            e.flashTimer = 0.08;
            e.vx = dir * 210;
            e.vy = -170;
            this.registerComboHit();

            const cx = e.x + e.w * 0.5;
            const cy = e.y + e.h * 0.5;

            if (e.hp <= 0) {
                e.state = 'DEAD';
                this.addHitstop(0.062);
                this.addShake(7, 0.2);
                this.particles.spawnHitSparks(cx, cy, dir, true);
                this.particles.spawnExplosion(
                    cx,
                    cy,
                    e.type === 'rusher' ? '#9e4b96' : e.type === 'shooter' ? '#4ca875' : '#8b9991',
                    '#ff69b4',
                    18
                );
                this.audio.playHit(this.combo, true);
                this.addScore(e.type === 'rusher' ? 60 : e.type === 'shooter' ? 75 : 50, cx, e.y - 12);
            } else {
                e.state = 'HURT';
                e.stateTimer = 0.22;
                this.addHitstop(0.048);
                this.addShake(4.8, 0.14);
                this.particles.spawnHitSparks(cx, cy, dir, false);
                this.audio.playHit(this.combo, false);
                this.addScore(10, cx, e.y - 10);
            }
        }

        _damageBoss(dmg, dir) {
            const b = this.boss;
            b.hp -= dmg;
            b.flashTimer = 0.085;
            this.registerComboHit();

            const cx = b.x + b.w * 0.5;
            const cy = b.y + b.h * 0.5;

            // Transição para Fase 2 (< 50% HP)
            if (b.phase === 1 && b.hp > 0 && b.hp <= Math.ceil(b.maxHp * 0.5)) {
                b.phase = 2;
                this.addShake(11, 0.35);
                this.particles.spawnExplosion(cx, cy, '#ffae42', '#ff3e6c', 20);
                this.particles.spawnText(cx, b.y - 26, 'Fúria! Fase 2', '#ffae42', 1.25);
            }

            if (b.hp <= 0) {
                b.hp = 0;
                b.state = 'DEAD';
                this.bossActive = false;
                this.projectiles = this.projectiles.filter((pr) => pr.fromPlayer);
                this.shockwaves = [];
                this.addHitstop(0.09);
                this.addShake(16, 0.55);
                this.particles.spawnHitSparks(cx, cy, dir, true);
                this.particles.spawnExplosion(cx, cy, '#ffd166', '#ff69b4', 36);
                this.audio.playBossSlam();
                this.audio.playStageClear();
                this.addScore(400 * this.stageNum, cx, b.y - 18);

                // Desbloqueia o baú do tesouro
                this.level.chest.unlocked = true;
                this.particles.spawnSparkles(
                    this.level.chest.x + this.level.chest.w * 0.5,
                    this.level.chest.y + this.level.chest.h * 0.5,
                    '#ffd166',
                    18
                );
                this.particles.spawnText(this.level.chest.x + 27, this.level.chest.y - 18, 'Baú liberado!', '#ffd166', 1.2);
            } else {
                this.addHitstop(0.05);
                this.addShake(5.8, 0.14);
                this.particles.spawnHitSparks(cx, cy, dir, false);
                this.audio.playHit(this.combo, false);
                this.addScore(15, cx, b.y - 12);
            }
        }

        _hurtPlayer(dmg, sourceX) {
            const p = this.player;
            if (p.invulnTimer > 0 || this.state !== 'PLAYING') return;

            p.hp = Math.max(0, p.hp - dmg);
            p.invulnTimer = PLAYER_DEFAULTS.invulnDuration;
            p.flashTimer = 0.09;
            p.attacking = false;
            const pushDir = p.x + p.w * 0.5 < sourceX ? -1 : 1;
            p.vx = pushDir * 285;
            p.vy = -300;
            p.grounded = false;
            p.squashX = 0.8;
            p.squashY = 1.24;

            this.resetCombo();
            this.addHitstop(0.055);
            this.addShake(11.5, 0.28);
            this.particles.spawnHitSparks(p.x + p.w * 0.5, p.y + p.h * 0.5, pushDir, true);
            this.audio.playPlayerHurt();

            if (p.hp <= 0) {
                this.state = 'DYING';
                this.player.deathFrame = 0;
                this.audio.playGameOver();
            }
        }

        _handlePitFall() {
            const p = this.player;
            p.hp = Math.max(0, p.hp - 1);
            this.resetCombo();
            this.addShake(10, 0.25);
            this.audio.playPlayerHurt();

            if (p.hp <= 0) {
                this.state = 'DYING';
                p.deathFrame = 0;
                this.audio.playGameOver();
            } else {
                p.x = this.respawnPoint.x;
                p.y = this.respawnPoint.y;
                p.vx = 0;
                p.vy = 0;
                p.invulnTimer = PLAYER_DEFAULTS.invulnDuration;
                this.particles.spawnSparkles(p.x + p.w * 0.5, p.y + p.h * 0.5, '#ff99d6', 10);
            }
        }

        _finishGameOver() {
            const isNewRecord = this._saveBestScore();
            this.state = 'GAME_OVER';
            this.input.clearTouch();
            this.ui.newRecordTag.classList.toggle('hidden', !isNewRecord);
            this.ui.overScore.textContent = String(this.score);
            this.ui.overBest.textContent = String(this.bestScore);
            this.ui.overStageCombo.textContent = `${this.stageNum} · x${this.bestComboRun}`;
            this._setOverlays({ over: true });
        }

        // =====================================================================
        // IA DE INIMIGOS (MÁQUINA DE ESTADOS: PATRULHA -> ALERTA -> PERSEGUIÇÃO -> TELEGRAPH -> ATAQUE)
        // =====================================================================
        _updateEnemies(dt) {
            const p = this.player;
            const pcx = p.x + p.w * 0.5;
            const pcy = p.y + p.h * 0.5;

            for (const e of this.enemies) {
                if (e.state === 'DEAD') continue;
                e.animTime += dt;
                if (e.flashTimer > 0) e.flashTimer = Math.max(0, e.flashTimer - dt);
                if (e.alertCooldown > 0) e.alertCooldown = Math.max(0, e.alertCooldown - dt);

                const ecx = e.x + e.w * 0.5;
                const ecy = e.y + e.h * 0.5;
                const dx = pcx - ecx;
                const dy = pcy - ecy;
                const dist = Math.hypot(dx, dy);

                switch (e.state) {
                    case 'PATROL':
                        e.vx = e.facing * e.speed;
                        if (e.x <= e.minX) { e.x = e.minX; e.facing = 1; }
                        if (e.x + e.w >= e.maxX) { e.x = e.maxX - e.w; e.facing = -1; }
                        if (dist < e.detectRange && Math.abs(dy) < 120 && e.alertCooldown <= 0) {
                            e.state = 'ALERT';
                            e.stateTimer = 0.34;
                            e.facing = dx >= 0 ? 1 : -1;
                            e.vx = 0;
                            e.vy = -125;
                            this.audio.playAlert();
                        }
                        break;

                    case 'ALERT':
                        e.vx = 0;
                        e.facing = dx >= 0 ? 1 : -1;
                        e.stateTimer -= dt;
                        if (e.stateTimer <= 0) {
                            e.state = e.type === 'shooter' ? 'TELEGRAPH' : 'CHASE';
                            e.stateTimer = e.type === 'shooter' ? 0.58 : 0.2;
                            e.shotFired = false;
                        }
                        break;

                    case 'CHASE':
                        e.facing = dx >= 0 ? 1 : -1;
                        e.vx = e.facing * e.chaseSpeed;
                        if (dist > e.detectRange * 1.45) {
                            e.state = 'PATROL';
                            e.alertCooldown = 0.7;
                        } else if (Math.abs(dx) < e.attackRange && Math.abs(dy) < 75) {
                            e.state = 'TELEGRAPH';
                            e.stateTimer = e.type === 'rusher' ? 0.38 : 0.48;
                            e.vx = -e.facing * 26;
                        }
                        break;

                    case 'TELEGRAPH':
                        e.vx *= Math.pow(0.05, dt);
                        e.stateTimer -= dt;
                        if (e.stateTimer <= 0) {
                            e.state = 'ATTACK';
                            if (e.type === 'shooter') {
                                e.stateTimer = 0.35;
                                this.audio.playShoot();
                                const spd = 240;
                                const len = Math.max(1, Math.hypot(dx, dy * 0.45));
                                this.projectiles.push({
                                    x: ecx + e.facing * 14,
                                    y: ecy - 2,
                                    vx: (dx / len) * spd,
                                    vy: ((dy * 0.45) / len) * spd,
                                    r: 8,
                                    fromPlayer: false,
                                    color: '#5ef2a5',
                                    life: 2.6,
                                });
                            } else {
                                e.stateTimer = e.type === 'rusher' ? 0.34 : 0.36;
                                e.vx = e.facing * (e.type === 'rusher' ? 355 : 225);
                                e.vy = e.type === 'rusher' ? -110 : -140;
                            }
                        }
                        break;

                    case 'ATTACK':
                        e.stateTimer -= dt;
                        if (e.stateTimer <= 0) {
                            e.state = 'RECOVER';
                            e.stateTimer = e.type === 'shooter' ? 1.15 : 0.52;
                            e.vx = 0;
                        }
                        break;

                    case 'RECOVER':
                        e.vx *= Math.pow(0.08, dt);
                        e.stateTimer -= dt;
                        if (e.stateTimer <= 0) {
                            e.state = dist < e.detectRange ? (e.type === 'shooter' ? 'TELEGRAPH' : 'CHASE') : 'PATROL';
                            if (e.type === 'shooter' && e.state === 'TELEGRAPH') {
                                e.stateTimer = 0.6;
                                e.facing = dx >= 0 ? 1 : -1;
                            }
                        }
                        break;

                    case 'HURT':
                        e.vx *= Math.pow(0.08, dt);
                        e.stateTimer -= dt;
                        if (e.stateTimer <= 0) {
                            e.state = 'CHASE';
                            if (e.type === 'shooter') {
                                e.state = 'TELEGRAPH';
                                e.stateTimer = 0.65;
                            }
                        }
                        break;
                }

                // Física do inimigo (mantém inimigos firmes nos limites da plataforma)
                e.vy = Math.min(MAX_FALL_SPEED, e.vy + GRAVITY * dt);
                e.x = clamp(e.x + e.vx * dt, e.minX, Math.max(e.minX, e.maxX - e.w));
                e.y += e.vy * dt;

                for (const plat of this.level.platforms) {
                    if (rectsOverlap(e, plat) && e.vy >= 0 && e.y + e.h - e.vy * dt <= plat.y + 18) {
                        e.y = plat.y - e.h;
                        e.vy = 0;
                    }
                }

                // Colisão com jogador
                if (rectsOverlap(p, e)) {
                    this._hurtPlayer(1, ecx);
                }
            }
        }

        // =====================================================================
        // IA DO MINI-BOSS (2 FASES COM PADRÕES TELEGRAPHADOS)
        // =====================================================================
        _updateBoss(dt) {
            const b = this.boss;
            if (!b || b.state === 'DEAD' || !this.bossActive) return;

            b.animTime += dt;
            if (b.flashTimer > 0) b.flashTimer = Math.max(0, b.flashTimer - dt);

            const p = this.player;
            const pcx = p.x + p.w * 0.5;
            const bcx = b.x + b.w * 0.5;
            const dx = pcx - bcx;
            const enrage = b.phase === 2;

            switch (b.state) {
                case 'IDLE':
                    b.vx *= Math.pow(0.05, dt);
                    b.facing = dx >= 0 ? 1 : -1;
                    b.stateTimer -= dt;
                    if (b.stateTimer <= 0) {
                        const pattern = b.attackPatternIdx % (enrage ? 3 : 2);
                        b.attackPatternIdx++;
                        b.telegraphKind = pattern === 0 ? 'dash' : pattern === 1 ? 'slam' : 'volley';
                        b.state = 'TELEGRAPH';
                        b.stateTimer = enrage ? 0.44 : 0.58;
                        b.shotsFired = false;
                        b.slamCount = 0;
                    }
                    break;

                case 'TELEGRAPH':
                    b.facing = dx >= 0 ? 1 : -1;
                    b.vx = 0;
                    b.stateTimer -= dt;
                    if (b.stateTimer <= 0) {
                        if (b.telegraphKind === 'dash') {
                            b.state = 'DASH';
                            b.stateTimer = enrage ? 0.56 : 0.62;
                            b.vx = b.facing * (enrage ? 420 : 340) * Math.min(1.2, b.difficulty);
                        } else if (b.telegraphKind === 'slam') {
                            b.state = 'JUMP_SLAM';
                            b.vy = -590;
                            b.vx = clamp(dx * 1.1, -240, 240);
                            b.grounded = false;
                            b.slamCount++;
                        } else {
                            b.state = 'VOLLEY';
                            b.stateTimer = 0.55;
                            b.shotsFired = false;
                        }
                    }
                    break;

                case 'DASH':
                    b.stateTimer -= dt;
                    if (b.x <= b.minX || b.x + b.w >= b.maxX) {
                        this.addShake(7, 0.16);
                        b.vx = 0;
                        b.state = 'RECOVER';
                        b.stateTimer = enrage ? 0.52 : 0.72;
                    } else if (b.stateTimer <= 0) {
                        b.vx = 0;
                        b.state = 'RECOVER';
                        b.stateTimer = enrage ? 0.52 : 0.72;
                    }
                    break;

                case 'JUMP_SLAM':
                    if (b.grounded && b.vy >= 0) {
                        this.addShake(11, 0.25);
                        this.audio.playBossSlam();
                        this.particles.spawnDust(bcx, b.y + b.h, 14, 210);
                        // Ondas de choque rasteiras para ambos os lados
                        this.shockwaves.push(
                            { x: bcx - 16, y: b.groundY - 18, vx: -255 - (enrage ? 55 : 0), w: 22, h: 18, life: 1.4 },
                            { x: bcx - 6, y: b.groundY - 18, vx: 255 + (enrage ? 55 : 0), w: 22, h: 18, life: 1.4 }
                        );
                        if (enrage && b.slamCount < 2) {
                            b.vy = -540;
                            b.vx = clamp(dx * 1.25, -260, 260);
                            b.grounded = false;
                            b.slamCount++;
                        } else {
                            b.vx = 0;
                            b.state = 'RECOVER';
                            b.stateTimer = enrage ? 0.65 : 0.85;
                        }
                    }
                    break;

                case 'VOLLEY':
                    if (!b.shotsFired) {
                        b.shotsFired = true;
                        this.audio.playShoot();
                        const angles = enrage ? [-0.24, 0, 0.24] : [-0.12, 0.12];
                        const baseDir = b.facing > 0 ? 0 : Math.PI;
                        for (const a of angles) {
                            const spd = 255;
                            this.projectiles.push({
                                x: bcx + b.facing * 26,
                                y: b.y + b.h * 0.45,
                                vx: Math.cos(baseDir + a) * spd,
                                vy: Math.sin(baseDir + a) * spd * 0.6,
                                r: 10,
                                fromPlayer: false,
                                color: '#ff8a4c',
                                life: 2.8,
                            });
                        }
                    }
                    b.stateTimer -= dt;
                    if (b.stateTimer <= 0) {
                        b.state = 'RECOVER';
                        b.stateTimer = enrage ? 0.62 : 0.85;
                    }
                    break;

                case 'RECOVER':
                    b.vx *= Math.pow(0.08, dt);
                    b.stateTimer -= dt;
                    if (b.stateTimer <= 0) {
                        b.state = 'IDLE';
                        b.stateTimer = enrage ? 0.28 : 0.55;
                    }
                    break;
            }

            // Física do Mini-Boss
            b.vy = Math.min(MAX_FALL_SPEED, b.vy + GRAVITY * dt);
            b.x = clamp(b.x + b.vx * dt, b.minX, b.maxX - b.w);
            b.y += b.vy * dt;
            if (b.y + b.h >= b.groundY) {
                b.y = b.groundY - b.h;
                b.vy = 0;
                b.grounded = true;
            } else {
                b.grounded = false;
            }

            if (rectsOverlap(p, b)) {
                this._hurtPlayer(1, bcx);
            }
        }

        _updateProjectiles(dt) {
            const p = this.player;
            for (let i = this.projectiles.length - 1; i >= 0; i--) {
                const pr = this.projectiles[i];
                pr.life -= dt;
                pr.x += pr.vx * dt;
                pr.y += pr.vy * dt;
                if (pr.life <= 0) {
                    this.projectiles.splice(i, 1);
                    continue;
                }

                const pb = { x: pr.x - pr.r, y: pr.y - pr.r, w: pr.r * 2, h: pr.r * 2 };

                if (pr.fromPlayer) {
                    let hit = false;
                    for (const e of this.enemies) {
                        if (e.state !== 'DEAD' && rectsOverlap(pb, e)) {
                            this._damageEnemy(e, 2, Math.sign(pr.vx) || 1);
                            hit = true;
                            break;
                        }
                    }
                    if (!hit && this.boss && this.boss.state !== 'DEAD' && rectsOverlap(pb, this.boss)) {
                        this._damageBoss(2, Math.sign(pr.vx) || 1);
                        hit = true;
                    }
                    if (hit) {
                        this.projectiles.splice(i, 1);
                        continue;
                    }
                } else if (rectsOverlap(pb, p)) {
                    this._hurtPlayer(1, pr.x);
                    this.projectiles.splice(i, 1);
                }
            }
        }

        _updateShockwaves(dt) {
            const p = this.player;
            for (let i = this.shockwaves.length - 1; i >= 0; i--) {
                const sw = this.shockwaves[i];
                sw.life -= dt;
                sw.x += sw.vx * dt;
                if (sw.life <= 0 || sw.x < this.level.bossArenaX - 60 || sw.x > this.level.worldWidth) {
                    this.shockwaves.splice(i, 1);
                    continue;
                }
                if (rectsOverlap(sw, p)) {
                    this._hurtPlayer(1, sw.x + sw.w * 0.5);
                }
            }
        }

        _updateCollectiblesAndCheckpoints(dt) {
            const p = this.player;

            // Moedas
            for (const c of this.level.coins) {
                if (c.taken) continue;
                const cb = { x: c.x - 12, y: c.y - 12, w: 24, h: 24 };
                if (rectsOverlap(p, cb)) {
                    c.taken = true;
                    this.audio.playCoin(this.combo);
                    this.particles.spawnSparkles(c.x, c.y, '#ffd166', 7);
                    this.addScore(10, c.x, c.y - 14);
                }
            }

            // Pickups (coração e estrela 2x)
            for (const item of this.level.pickups) {
                if (item.taken) continue;
                const ib = { x: item.x - 14, y: item.y - 14, w: 28, h: 28 };
                if (rectsOverlap(p, ib)) {
                    item.taken = true;
                    this.audio.playPickup(item.kind);
                    if (item.kind === 'heart') {
                        const healed = p.hp < p.maxHp;
                        p.hp = Math.min(p.maxHp, p.hp + 1);
                        this.particles.spawnSparkles(item.x, item.y, '#ff6b9d', 12);
                        this.particles.spawnText(item.x, item.y - 16, healed ? '+1 Vida!' : '+100', '#ff85b3', 1.05);
                        if (!healed) this.addScore(100, item.x, item.y - 34, false);
                    } else {
                        this.starBuffTimer = 10;
                        this.particles.spawnSparkles(item.x, item.y, '#ffd166', 14);
                        this.particles.spawnText(item.x, item.y - 16, '2x Pontos!', '#ffd166', 1.15);
                    }
                }
            }

            // Checkpoints
            for (const cp of this.level.checkpoints) {
                if (cp.active) continue;
                const cpb = { x: cp.x - 18, y: cp.y - 68, w: 36, h: 68 };
                if (rectsOverlap(p, cpb)) {
                    cp.active = true;
                    this.respawnPoint = { x: cp.x - p.w * 0.5, y: cp.y - p.h - 4 };
                    this.audio.playPickup('checkpoint');
                    this.particles.spawnSparkles(cp.x, cp.y - 44, '#ff69b4', 14);
                    this.particles.spawnText(cp.x, cp.y - 72, 'Checkpoint!', '#ffd166', 1.1);
                }
            }

            // Baú de conclusão da fase
            const chest = this.level.chest;
            if (chest.unlocked && !chest.opened && rectsOverlap(p, chest)) {
                chest.opened = true;
                this.addScore(250, chest.x + chest.w * 0.5, chest.y - 20);
                this._saveBestScore();
                this.particles.spawnExplosion(chest.x + chest.w * 0.5, chest.y + chest.h * 0.5, '#ffd166', '#ff69b4', 28);
                this.audio.playStageClear();
                this.state = 'STAGE_CLEAR';
                this.input.clearTouch();
                this.ui.clearTitle.textContent = `Fase ${this.stageNum} concluída!`;
                this.ui.clearSub.textContent = `Você derrotou ${this.boss.name} e abriu o baú dourado.`;
                this.ui.clearScore.textContent = String(this.score);
                this.ui.clearCombo.textContent = `x${this.bestComboRun}`;
                this.ui.clearBest.textContent = String(this.bestScore);
                this._setOverlays({ clear: true, hud: true });
            }
        }

        _updateCamera(dt) {
            const targetX = this.bossActive
                ? clamp(this.level.bossArenaX - (this.viewW - 760) * 0.5, 0, Math.max(0, this.level.worldWidth - this.viewW))
                : clamp(this.player.x + this.player.w * 0.5 + this.player.facing * 45 - this.viewW * 0.42, 0, Math.max(0, this.level.worldWidth - this.viewW));

            const targetY = this.level.groundY - this.viewH * (this.cssW < this.cssH ? 0.58 : 0.72);
            this.camera.x = lerp(this.camera.x, targetX, Math.min(1, dt * 6.5));
            this.camera.y = lerp(this.camera.y, targetY, Math.min(1, dt * 5));
        }

        // =====================================================================
        // RENDERIZAÇÃO (PARALLAX 3 CAMADAS + SPRITES NÍTIDOS + EFEITOS)
        // =====================================================================
        _render() {
            const ctx = this.ctx;
            const theme = this.level.theme;

            // Céu base em tela cheia
            const skyGrad = ctx.createLinearGradient(0, 0, 0, this.cssH);
            skyGrad.addColorStop(0, theme.skyTop);
            skyGrad.addColorStop(1, theme.skyBottom);
            ctx.fillStyle = skyGrad;
            ctx.fillRect(0, 0, this.cssW, this.cssH);

            // Parallax em coordenadas de tela
            this._drawParallax(ctx, theme);

            // Aplica escala responsiva + câmera + screen shake
            const sx = this.shakeTime > 0 ? (Math.random() - 0.5) * 2 * this.shakeIntensity : 0;
            const sy = this.shakeTime > 0 ? (Math.random() - 0.5) * 2 * this.shakeIntensity : 0;

            ctx.save();
            ctx.scale(this.viewScale, this.viewScale);
            ctx.translate(-Math.round(this.camera.x) + sx, -Math.round(this.camera.y) + sy);

            this._drawPlatforms(ctx, theme);
            if (this.bossActive && this.boss && this.boss.state !== 'DEAD') {
                const bx = this.level.bossArenaX - 24;
                ctx.save();
                ctx.strokeStyle = `rgba(255, 105, 180, ${0.45 + 0.25 * Math.sin(this.globalTime * 7)})`;
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.moveTo(bx, this.level.groundY - 220);
                ctx.lineTo(bx, this.level.groundY);
                ctx.stroke();
                ctx.restore();
            }
            this._drawCheckpoints(ctx);
            this._drawChest(ctx);
            this._drawCollectibles(ctx);
            this._drawEnemies(ctx);
            this._drawBoss(ctx);
            this._drawPlayer(ctx);
            this._drawProjectilesAndWaves(ctx);
            this.particles.draw(ctx);

            ctx.restore();

            // Pólen / vaga-lumes atmosféricos em foreground
            this._drawAmbientMotes(ctx, theme);
        }

        _drawParallax(ctx, theme) {
            // Camada 0: cenário original cenario.jpg com repetição espelhada suave
            if (assets.bg.loaded) {
                const img = assets.bg.img;
                const drawH = this.cssH * 1.05;
                const drawW = drawH * (img.width / img.height);
                const offset = -((this.camera.x * 0.12) % (drawW * 2));
                ctx.save();
                ctx.globalAlpha = 0.52;
                for (let x = offset - drawW * 2; x < this.cssW + drawW; x += drawW * 2) {
                    ctx.drawImage(img, x, -10, drawW, drawH);
                    ctx.save();
                    ctx.translate(x + drawW * 2, -10);
                    ctx.scale(-1, 1);
                    ctx.drawImage(img, 0, 0, drawW, drawH);
                    ctx.restore();
                }
                ctx.restore();
            }

            // Véu atmosférico da fase
            ctx.fillStyle = theme.bgTint;
            ctx.fillRect(0, 0, this.cssW, this.cssH);

            // Camada 1: montanhas/colinas distantes
            this._drawRidgeLayer(ctx, 0.25, this.cssH * 0.62, 74, 240, theme.mountainFar);
            // Camada 2: copa e relevo intermediário
            this._drawRidgeLayer(ctx, 0.48, this.cssH * 0.72, 52, 165, theme.mountainNear);
        }

        _drawRidgeLayer(ctx, speed, baseY, amp, step, color) {
            const scroll = this.camera.x * speed;
            const startIdx = Math.floor(scroll / step) - 1;
            const count = Math.ceil(this.cssW / step) + 4;
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(-20, this.cssH + 10);
            for (let i = 0; i <= count; i++) {
                const worldIdx = startIdx + i;
                const px = worldIdx * step - scroll;
                const h = Math.sin(worldIdx * 1.37) * amp * 0.55 + Math.cos(worldIdx * 0.73) * amp * 0.45;
                ctx.lineTo(px, baseY - Math.abs(h));
            }
            ctx.lineTo(this.cssW + 40, this.cssH + 10);
            ctx.closePath();
            ctx.fill();
        }

        _drawAmbientMotes(ctx, theme) {
            ctx.save();
            ctx.fillStyle = theme.ambientColor;
            for (const m of this.ambientMotes) {
                const px = m.x * this.viewScale;
                const py = m.y * this.viewScale;
                if (px < -10 || px > this.cssW + 10 || py < -10 || py > this.cssH + 10) continue;
                const pulse = 0.55 + 0.45 * Math.sin(this.globalTime * 2.5 + m.phase);
                ctx.globalAlpha = pulse * 0.7;
                ctx.beginPath();
                ctx.arc(px, py, m.r, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }

        _drawPlatforms(ctx, theme) {
            for (const p of this.level.platforms) {
                // Corpo com textura de Rock2 sutil
                ctx.fillStyle = p.kind === 'ground' ? theme.groundBody : theme.stoneBody;
                ctx.fillRect(p.x, p.y, p.w, p.h);

                if (assets.tile.loaded) {
                    ctx.save();
                    ctx.globalAlpha = 0.24;
                    ctx.imageSmoothingEnabled = false;
                    const tileS = 32;
                    ctx.beginPath();
                    ctx.rect(p.x, p.y + 8, p.w, Math.min(p.h - 8, 96));
                    ctx.clip();
                    for (let tx = p.x; tx < p.x + p.w; tx += tileS) {
                        for (let ty = p.y + 8; ty < p.y + Math.min(p.h, 104); ty += tileS) {
                            ctx.drawImage(assets.tile.img, tx, ty, tileS, tileS);
                        }
                    }
                    ctx.restore();
                }

                // Grama/topo iluminado para leitura instantânea das bordas
                ctx.fillStyle = p.kind === 'moving' ? '#ffd166' : (p.kind === 'ground' ? theme.groundTop : theme.stoneTop);
                ctx.fillRect(p.x, p.y, p.w, 8);
                ctx.fillStyle = 'rgba(255,255,255,0.22)';
                ctx.fillRect(p.x, p.y, p.w, 2);

                ctx.strokeStyle = 'rgba(0,0,0,0.35)';
                ctx.lineWidth = 2;
                ctx.strokeRect(p.x + 1, p.y + 1, p.w - 2, p.h - 2);
            }
        }

        _drawCheckpoints(ctx) {
            for (const cp of this.level.checkpoints) {
                const x = cp.x;
                const y = cp.y;
                // Mastro de pedra
                ctx.fillStyle = '#475550';
                ctx.fillRect(x - 4, y - 58, 8, 58);
                ctx.fillStyle = '#6c7c75';
                ctx.fillRect(x - 10, y - 8, 20, 8);

                // Bandeira / lanterna
                ctx.fillStyle = cp.active ? '#ff69b4' : '#647470';
                ctx.beginPath();
                ctx.moveTo(x + 4, y - 56);
                ctx.lineTo(x + 28, y - 47 + (cp.active ? Math.sin(this.globalTime * 7) * 2.5 : 0));
                ctx.lineTo(x + 4, y - 36);
                ctx.closePath();
                ctx.fill();

                if (cp.active) {
                    const glow = ctx.createRadialGradient(x, y - 58, 2, x, y - 58, 22);
                    glow.addColorStop(0, 'rgba(255, 209, 102, 0.9)');
                    glow.addColorStop(1, 'rgba(255, 105, 180, 0)');
                    ctx.fillStyle = glow;
                    ctx.beginPath();
                    ctx.arc(x, y - 58, 22, 0, Math.PI * 2);
                    ctx.fill();
                }

                ctx.fillStyle = cp.active ? '#ffd166' : '#8c9c97';
                ctx.beginPath();
                ctx.arc(x, y - 58, 6, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        _drawChest(ctx) {
            const c = this.level.chest;
            const bob = c.unlocked ? Math.sin(this.globalTime * 5) * 4 : 0;

            if (c.unlocked) {
                const g = ctx.createRadialGradient(c.x + c.w * 0.5, c.y + c.h * 0.5, 6, c.x + c.w * 0.5, c.y + c.h * 0.5, 58);
                g.addColorStop(0, 'rgba(255, 209, 102, 0.65)');
                g.addColorStop(1, 'rgba(255, 209, 102, 0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(c.x + c.w * 0.5, c.y + c.h * 0.5, 58, 0, Math.PI * 2);
                ctx.fill();
            }

            ctx.save();
            if (!c.unlocked) ctx.globalAlpha = 0.45;
            if (assets.chest.loaded) {
                ctx.drawImage(assets.chest.img, c.x, c.y + bob, c.w, c.h);
            } else {
                ctx.fillStyle = '#a46b28';
                ctx.fillRect(c.x, c.y + bob, c.w, c.h);
            }
            ctx.restore();

            if (!c.unlocked && this.boss && this.boss.state !== 'DEAD') {
                ctx.fillStyle = 'rgba(0,0,0,0.65)';
                ctx.font = '700 12px Outfit, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('Derrote o chefe', c.x + c.w * 0.5, c.y - 10);
            }
        }

        _drawCollectibles(ctx) {
            // Moedas com 15 frames reais de coin1_16x16.png
            const coinFrame = (this.globalTime * 14) % 15;
            for (const c of this.level.coins) {
                if (c.taken) continue;
                const y = c.y + Math.sin(this.globalTime * 4 + c.x * 0.04) * 3.5;
                if (!drawSpriteFrame(ctx, assets.coin, 15, coinFrame, c.x - 12, y - 12, 24, 24, false, false, null)) {
                    ctx.fillStyle = '#ffd166';
                    ctx.beginPath();
                    ctx.arc(c.x, y, 10, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // Corações e Estrelas 2x
            for (const item of this.level.pickups) {
                if (item.taken) continue;
                const y = item.y + Math.sin(this.globalTime * 3.6 + item.x * 0.03) * 4.5;
                ctx.save();
                ctx.translate(item.x, y);
                if (item.kind === 'heart') {
                    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, 22);
                    g.addColorStop(0, 'rgba(255, 92, 141, 0.55)');
                    g.addColorStop(1, 'rgba(255, 92, 141, 0)');
                    ctx.fillStyle = g;
                    ctx.beginPath();
                    ctx.arc(0, 0, 22, 0, Math.PI * 2);
                    ctx.fill();

                    ctx.fillStyle = '#ff4d7d';
                    ctx.beginPath();
                    ctx.moveTo(0, 10);
                    ctx.bezierCurveTo(-15, -1, -13, -13, -6, -12);
                    ctx.bezierCurveTo(-2, -11, 0, -7, 0, -7);
                    ctx.bezierCurveTo(0, -7, 2, -11, 6, -12);
                    ctx.bezierCurveTo(13, -13, 15, -1, 0, 10);
                    ctx.fill();
                } else {
                    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, 26);
                    g.addColorStop(0, 'rgba(255, 209, 102, 0.7)');
                    g.addColorStop(1, 'rgba(255, 209, 102, 0)');
                    ctx.fillStyle = g;
                    ctx.beginPath();
                    ctx.arc(0, 0, 26, 0, Math.PI * 2);
                    ctx.fill();

                    ctx.rotate(this.globalTime * 1.4);
                    ctx.fillStyle = '#ffd166';
                    ctx.beginPath();
                    for (let i = 0; i < 10; i++) {
                        const r = i % 2 === 0 ? 12 : 5.5;
                        const a = (i * Math.PI) / 5 - Math.PI / 2;
                        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
                        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
                    }
                    ctx.closePath();
                    ctx.fill();
                }
                ctx.restore();
            }
        }

        _drawEnemies(ctx) {
            for (const e of this.enemies) {
                if (e.state === 'DEAD') continue;

                const isTelegraph = e.state === 'TELEGRAPH';
                const tint =
                    e.type === 'rusher' ? 'rgba(176, 56, 156, 0.52)' :
                    e.type === 'shooter' ? 'rgba(54, 178, 118, 0.5)' :
                    null;

                const cx = e.x + e.w * 0.5;
                const cy = e.y + e.h * 0.5;

                // Brilho de aviso no telegraph de ataque
                if (isTelegraph) {
                    const pulse = 0.5 + 0.5 * Math.sin(this.globalTime * 28);
                    ctx.fillStyle = `rgba(255, 92, 108, ${0.28 + pulse * 0.35})`;
                    ctx.beginPath();
                    ctx.arc(cx, cy, e.w * 0.85, 0, Math.PI * 2);
                    ctx.fill();
                }

                // Sombra
                ctx.fillStyle = 'rgba(0,0,0,0.28)';
                ctx.beginPath();
                ctx.ellipse(cx, e.y + e.h - 1, e.w * 0.42, 4, 0, 0, Math.PI * 2);
                ctx.fill();

                const hop = e.state === 'CHASE' || e.state === 'PATROL' ? Math.abs(Math.sin(e.animTime * 9)) * 3 : 0;
                const wobble = isTelegraph ? Math.sin(this.globalTime * 45) * 2.5 : 0;

                if (!drawSpriteFrame(ctx, assets.enemy, 1, 0, e.x + wobble, e.y - hop, e.w, e.h, e.facing < 0, e.flashTimer > 0, tint)) {
                    ctx.fillStyle = e.flashTimer > 0 ? '#fff' : (e.type === 'rusher' ? '#b0389c' : '#6c7a74');
                    ctx.fillRect(e.x, e.y - hop, e.w, e.h);
                }

                // Olhos expressivos para diferenciar arquétipos e direção
                if (e.flashTimer <= 0) {
                    const eyeX = cx + e.facing * 5;
                    const eyeY = cy - 4 - hop;
                    ctx.fillStyle = isTelegraph ? '#ffea66' : (e.type === 'rusher' ? '#ff69d4' : e.type === 'shooter' ? '#70ffbf' : '#ff4f6d');
                    ctx.fillRect(eyeX - 5, eyeY, 4, 4);
                    ctx.fillRect(eyeX + 2, eyeY, 4, 4);
                }

                // Ícone "!" de alerta da FSM
                if (e.state === 'ALERT') {
                    ctx.font = '700 22px Fredoka, sans-serif';
                    ctx.textAlign = 'center';
                    ctx.strokeStyle = '#111';
                    ctx.lineWidth = 4;
                    ctx.strokeText('!', cx, e.y - 12);
                    ctx.fillStyle = '#ffd166';
                    ctx.fillText('!', cx, e.y - 12);
                }

                // Mini barra de vida após tomar dano
                if (e.hp < e.maxHp) {
                    const bw = e.w;
                    const bx = e.x;
                    const by = e.y - 10;
                    ctx.fillStyle = 'rgba(0,0,0,0.6)';
                    ctx.fillRect(bx, by, bw, 5);
                    ctx.fillStyle = '#ff5c6c';
                    ctx.fillRect(bx + 1, by + 1, (bw - 2) * clamp(e.hp / e.maxHp, 0, 1), 3);
                }
            }
        }

        _drawBoss(ctx) {
            const b = this.boss;
            if (!b || b.state === 'DEAD') return;

            const cx = b.x + b.w * 0.5;
            const cy = b.y + b.h * 0.5;
            const enrage = b.phase === 2;
            const isTelegraph = b.state === 'TELEGRAPH';

            // Aura de fúria / telegraph
            if (isTelegraph || enrage) {
                const pulse = 0.5 + 0.5 * Math.sin(this.globalTime * (isTelegraph ? 26 : 9));
                const g = ctx.createRadialGradient(cx, cy, 12, cx, cy, b.w * 0.95);
                g.addColorStop(0, isTelegraph ? `rgba(255, 80, 90, ${0.42 + pulse * 0.3})` : `rgba(255, 140, 40, ${0.22 + pulse * 0.16})`);
                g.addColorStop(1, 'rgba(255, 60, 60, 0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(cx, cy, b.w * 0.95, 0, Math.PI * 2);
                ctx.fill();
            }

            // Sombra
            ctx.fillStyle = 'rgba(0,0,0,0.36)';
            ctx.beginPath();
            ctx.ellipse(cx, b.groundY - 1, b.w * 0.45, 7, 0, 0, Math.PI * 2);
            ctx.fill();

            const wobble = isTelegraph ? Math.sin(this.globalTime * 48) * 3 : 0;
            const tint = enrage ? 'rgba(255, 70, 50, 0.38)' : (this.stageNum % 2 === 0 ? 'rgba(62, 54, 102, 0.48)' : null);
            if (!drawSpriteFrame(ctx, assets.enemy, 1, 0, b.x + wobble, b.y, b.w, b.h, b.facing < 0, b.flashTimer > 0, tint)) {
                ctx.fillStyle = b.flashTimer > 0 ? '#fff' : '#4f5d57';
                ctx.fillRect(b.x, b.y, b.w, b.h);
            }

            // Coroa dourada do Mini-Boss
            ctx.save();
            ctx.translate(cx + wobble, b.y + 4);
            ctx.fillStyle = '#ffd166';
            ctx.strokeStyle = '#754c00';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(-22, 0);
            ctx.lineTo(-26, -16);
            ctx.lineTo(-10, -7);
            ctx.lineTo(0, -21);
            ctx.lineTo(10, -7);
            ctx.lineTo(26, -16);
            ctx.lineTo(22, 0);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            ctx.restore();

            // Olhos do boss
            if (b.flashTimer <= 0) {
                const ex = cx + b.facing * 11 + wobble;
                const ey = cy - 8;
                ctx.fillStyle = enrage || isTelegraph ? '#ffdf4d' : '#ff4058';
                ctx.fillRect(ex - 11, ey, 8, 8);
                ctx.fillRect(ex + 3, ey, 8, 8);
            }
        }

        _drawPlayer(ctx) {
            const p = this.player;
            if (this.state !== 'DYING' && p.invulnTimer > 0 && Math.floor(p.invulnTimer * 18) % 2 === 0) {
                return;
            }

            const cx = p.x + p.w * 0.5;
            const bottomY = p.y + p.h;

            // Aura dourada quando buff de 2x está ativo
            if (this.starBuffTimer > 0) {
                const g = ctx.createRadialGradient(cx, p.y + p.h * 0.5, 4, cx, p.y + p.h * 0.5, 36);
                g.addColorStop(0, 'rgba(255, 209, 102, 0.45)');
                g.addColorStop(1, 'rgba(255, 209, 102, 0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(cx, p.y + p.h * 0.5, 36, 0, Math.PI * 2);
                ctx.fill();
            }

            // Sombra de contato
            if (p.grounded) {
                ctx.fillStyle = 'rgba(0,0,0,0.28)';
                ctx.beginPath();
                ctx.ellipse(cx, bottomY - 1, 14, 4, 0, 0, Math.PI * 2);
                ctx.fill();
            }

            const dw = 48 * p.squashX;
            const dh = 48 * p.squashY;
            const dx = cx - dw * 0.5;
            const dy = bottomY - dh + 3;
            const flipX = p.facing < 0;
            const flash = p.flashTimer > 0;

            let sprite = assets.idle;
            let frames = 1;
            let frameIdx = 0;

            if (this.state === 'DYING') {
                sprite = assets.death;
                frames = 8;
                frameIdx = Math.min(7, p.deathFrame);
            } else if (p.attacking) {
                sprite = assets.attack;
                frames = 4;
                frameIdx = clamp((1 - p.attackTimer / PLAYER_DEFAULTS.attackDuration) * 4, 0, 3);
            } else if (!p.grounded) {
                sprite = assets.jump;
                frames = 8;
                frameIdx = p.vy < -160 ? 2 : p.vy < 120 ? 4 : 6;
            } else if (Math.abs(p.vx) > 25) {
                sprite = assets.walk;
                frames = 6;
                frameIdx = (p.animTime * 11) % 6;
            }

            if (!drawSpriteFrame(ctx, sprite, frames, frameIdx, dx, dy, dw, dh, flipX, flash, null)) {
                ctx.fillStyle = flash ? '#fff' : '#ff69b4';
                ctx.fillRect(p.x, p.y, p.w, p.h);
            }

            // Arco rosa de impacto do soco
            if (p.attacking) {
                const progress = 1 - p.attackTimer / PLAYER_DEFAULTS.attackDuration;
                ctx.save();
                ctx.globalAlpha = clamp(1 - progress, 0, 1) * 0.9;
                ctx.strokeStyle = '#ff99d6';
                ctx.lineWidth = 6 * (1 - progress * 0.5);
                ctx.lineCap = 'round';
                ctx.beginPath();
                const arcX = cx + p.facing * 20;
                const arcY = p.y + p.h * 0.5;
                if (p.facing > 0) ctx.arc(arcX, arcY, 24, -0.95, 0.95);
                else ctx.arc(arcX, arcY, 24, Math.PI - 0.95, Math.PI + 0.95);
                ctx.stroke();
                ctx.restore();
            }
        }

        _drawProjectilesAndWaves(ctx) {
            for (const pr of this.projectiles) {
                ctx.save();
                ctx.fillStyle = pr.fromPlayer ? '#ff69b4' : pr.color;
                ctx.shadowColor = ctx.fillStyle;
                ctx.shadowBlur = 10;
                ctx.beginPath();
                ctx.arc(pr.x, pr.y, pr.r, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = '#fff';
                ctx.beginPath();
                ctx.arc(pr.x, pr.y, pr.r * 0.45, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }

            for (const sw of this.shockwaves) {
                ctx.save();
                ctx.fillStyle = '#ff9c42';
                ctx.beginPath();
                ctx.moveTo(sw.x, sw.y + sw.h);
                ctx.lineTo(sw.x + sw.w * 0.5, sw.y);
                ctx.lineTo(sw.x + sw.w, sw.y + sw.h);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
            }
        }
    }

    // Inicializa o jogo assim que o DOM estiver pronto
    window.addEventListener('DOMContentLoaded', () => {
        window.__pinkMonsterGame = new Game();
    });
})();
