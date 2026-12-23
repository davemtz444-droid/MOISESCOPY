import SignalsmithStretch from "signalsmith-stretch";

/** Cambio de tono en tiempo real (Signalsmith Stretch, licencia MIT). */
export interface StretchNode extends AudioWorkletNode {
  schedule(change: { active?: boolean; semitones?: number; output?: number }): void;
  latency(): Promise<number>;
}

export async function createStretch(context: AudioContext): Promise<StretchNode> {
  const node = (await SignalsmithStretch(context, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })) as StretchNode;
  node.channelCount = 2;
  node.channelCountMode = "explicit";
  return node;
}
