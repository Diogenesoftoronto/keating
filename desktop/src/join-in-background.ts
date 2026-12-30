import { joinSwarm, type SwarmFactory } from "@keating/p2p-core";

/**
 * Announces this device in the background. Waiting for the network here would
 * keep the learner's own lessons from opening on a train.
 */
export const joinInBackground: SwarmFactory = async (topic, replicate) => {
	const swarm = await joinSwarm(topic, replicate);
	void swarm.ready().catch(() => {});
	return {
		get peerCount() { return swarm.peerCount; },
		ready: async () => {},
		destroy: () => swarm.destroy(),
		onPeerChange: (listener) => swarm.onPeerChange(listener),
	};
};
