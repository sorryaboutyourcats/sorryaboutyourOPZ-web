interface MonoRoute {
  source: MediaElementAudioSourceNode;
  mixer: GainNode;
  forceMono: boolean;
}

/**
 * Lazily routes video/media elements through a shared Web Audio AudioContext so
 * per-clip "Force Mono" sums stereo L+R channels identically into centered mono.
 * Elements with Force Mono disabled from the start stay on the native audio path.
 */
export class VideoMonoAudioRouter {
  private ctx: AudioContext | null = null;
  private readonly routes = new WeakMap<HTMLMediaElement, MonoRoute>();

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      this.ctx = new AudioCtx();
    } catch {
      return null;
    }
    return this.ctx;
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  setForceMono(mediaEl: HTMLMediaElement, forceMono: boolean): void {
    let route = this.routes.get(mediaEl);
    if (!route) {
      if (!forceMono) {
        return;
      }
      const ctx = this.ensureContext();
      if (!ctx) return;
      try {
        const source = ctx.createMediaElementSource(mediaEl);
        const mixer = ctx.createGain();
        mixer.gain.value = 1;
        source.connect(mixer);
        mixer.connect(ctx.destination);
        route = { source, mixer, forceMono: false };
        this.routes.set(mediaEl, route);
      } catch {
        // Ignore if element is already attached or context creation failed
        return;
      }
    }

    route.forceMono = forceMono;
    if (forceMono) {
      route.mixer.channelCount = 1;
      route.mixer.channelCountMode = 'explicit';
      route.mixer.channelInterpretation = 'speakers';
    } else {
      route.mixer.channelCount = 2;
      route.mixer.channelCountMode = 'max';
      route.mixer.channelInterpretation = 'speakers';
    }
    mediaEl.dataset.forceMono = forceMono ? '1' : '0';
    this.resume();
  }

  detach(mediaEl: HTMLMediaElement): void {
    const route = this.routes.get(mediaEl);
    if (route) {
      try {
        route.source.disconnect();
      } catch {
        // Ignore already disconnected node
      }
      try {
        route.mixer.disconnect();
      } catch {
        // Ignore already disconnected node
      }
      this.routes.delete(mediaEl);
    }
    delete mediaEl.dataset.forceMono;
  }
}

export const videoMonoAudio = new VideoMonoAudioRouter();
