// A shot uses exactly one C# plan and one camera transform per attempt. No UI state here.
export const ATTEMPTS = 12;
export const breathe = () => new Promise(resolve => setTimeout(resolve));

export function createCapture(vision, station) {
  return async function shoot(options, frameIndex, [width, height], signal) {
    const text = JSON.stringify(options);
    station.resize(width, height);
    let shot, truth, planes;
    const pinned = options.pinnedFrame?.index === frameIndex;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      shot = JSON.parse(vision.Plan(text, frameIndex, pinned ? options.pinnedFrame.attempt : attempt));
      await station.arrange(shot);
      planes = station.capture();
      truth = JSON.parse(vision.Annotate(shot.parts.map(p => p.kind)));
      // A blank view through a manually aimed lens is intentional. Don't hunt for another subject.
      if (!truth.rejected || pinned || (options.fixedCamera && truth.labels.length === 0)) break;
      if (signal) {
        await breathe();
        signal.throwIfAborted();
      }
    }
    vision.Expose(options.seed | 0, frameIndex, shot.attempt, shot.noise);
    return { shot, truth, width, height, rgb: planes.rgb(), depth: planes.depth(), mask: planes.mask() };
  };
}
