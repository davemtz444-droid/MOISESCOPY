declare module "signalsmith-stretch" {
  export default function SignalsmithStretch(
    context: AudioContext,
    options?: AudioWorkletNodeOptions,
  ): Promise<AudioWorkletNode>;
}
