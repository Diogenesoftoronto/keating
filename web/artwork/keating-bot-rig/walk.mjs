// Bake the desk lap in model space (mm). The player only has to sample a
// normal glTF clip. No runtime physics, stretching or per-frame IK.
import * as T from "three";

export const leg = { hipX: 31, length: 33, spread: 0.18, toeOut: 0.09 };
const { hipX, length, spread, toeOut } = leg;
const stance = hipX + length * Math.sin(spread);
export const standingHeight = length * (1 + Math.cos(spread));
const turn = 4, lap = 20, last = lap + 2 * turn;
const radius = 97;
const smooth = t => T.MathUtils.smootherstep(t, 0, 1);
const rotation = (x, y, z) => new T.Quaternion().setFromEuler(new T.Euler(x, y, z));

// March a quarter turn, follow a circle upstage, then face the learner.
// Sample this same curve for the pelvis and the two concentric footpaths.
function path(t, offset = 0) {
	const arc = T.MathUtils.clamp((t - turn) / lap, 0, 1) * 2 * Math.PI;
	const yaw = arc + Math.PI / 2 * T.MathUtils.clamp(Math.min(t, last - t) / turn, 0, 1);
	const x = radius * Math.sin(arc) + offset * Math.cos(yaw);
	const z = radius * (Math.cos(arc) - 1) - offset * Math.sin(yaw);
	return { x, z, yaw };
}

function stride(frame) {
	const cycle = frame / 10;
	const step = Math.min(last, Math.floor(cycle));
	const phase = cycle - step;
	const support = step % 2 === 0 ? -1 : 1;
	const envelope = smooth(cycle) * smooth(last + 1 - cycle);
	const lift = Math.sin(Math.PI * phase) ** 2;
	const t = T.MathUtils.clamp(cycle - 0.5, 0, last);
	const body = path(t, support * 6 * lift);
	const yaw = rotation(0, body.yaw, 0);
	const inverse = yaw.clone().invert();
	const legs = [];
	// A little more compression on contact. If the outside foot is far
	// ahead on a bend, lower the pelvis just enough to stay within reach.
	let height = standingHeight - (5 - 3 * lift) * envelope;
	for (const s of [-1, 1]) {
		const moving = s !== support;
		const from = Math.max(0, step - 1), to = Math.min(last, step + 1);
		const mark = moving ? T.MathUtils.lerp(from, to, smooth(phase)) : step;
		const foot = path(mark, s * stance);
		const ankle = new T.Vector3(foot.x - body.x, 0, foot.z - body.z).applyQuaternion(inverse);
		ankle.x -= s * hipX;
		const rise = moving ? 13 * lift : 0;
		height = Math.min(height, rise + Math.sqrt((2 * length) ** 2 - ankle.lengthSq()));
		const pitch = moving ? 0.24 * Math.sin(phase * 2 * Math.PI) * lift : 0;
		const facing = rotation(0, foot.yaw - body.yaw + s * toeOut, 0).multiply(rotation(pitch, 0, 0));
		legs.push({ s, ankle, facing, rise });
	}
	const lead = path(t + 0.85).yaw - body.yaw;
	const pose = {
		"Walker.position": [body.x, height - standingHeight, body.z],
		"Walker.quaternion": yaw.toArray(),
		"LookAhead.quaternion": rotation(0, lead * envelope, 0).toArray(),
	};
	for (const { s, ankle, facing, rise } of legs) {
		// Equal link lengths give an isosceles triangle. Solve the hip in
		// the knee's bending plane, then undo both rotations at the ankle.
		const side = s === 1 ? "Left" : "Right";
		ankle.y = rise - height;
		const bend = Math.acos(Math.min(1, ankle.length() / (2 * length)));
		const roll = Math.atan2(ankle.x, -ankle.y);
		const pitch = Math.atan2(-ankle.z, Math.hypot(ankle.x, ankle.y)) - bend;
		const thigh = rotation(0, 0, roll).multiply(rotation(pitch, 0, 0));
		const knee = rotation(2 * bend, 0, 0);
		const boot = thigh.clone().multiply(knee).invert().multiply(facing);
		pose["Thigh" + side + ".quaternion"] = thigh.toArray();
		pose["Knee" + side + ".quaternion"] = knee.toArray();
		// A floating knee guard bisects the hinge angle so its lip stays
		// clear of the boot through the deepest part of the swing.
		pose["Cuff" + side + ".quaternion"] = rotation(-bend, 0, 0).toArray();
		pose["Ankle" + side + ".quaternion"] = boot.toArray();
		pose["Swing" + side + ".quaternion"] = rotation(0.44 * s * support * Math.cos(phase * Math.PI) * envelope, 0, 0).toArray();
	}
	return pose;
}

export function walkClip() {
	const times = Array.from({ length: (last + 1) * 10 + 1 }, (_, i) => i / 30);
	const poses = times.map((_, i) => stride(i));
	const tracks = Object.keys(poses[0]).map(name => {
		const Track = name.endsWith(".position") ? T.VectorKeyframeTrack : T.QuaternionKeyframeTrack;
		return new Track(name, times, poses.flatMap(pose => pose[name]));
	});
	return new T.AnimationClip("Walk", -1, tracks);
}
