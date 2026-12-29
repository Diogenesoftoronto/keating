/** Shown for as long as this device does not hold what the learner did here. */
export function Unkept() {
	return <p role="alert" className="cb-unkept"><b>Your answers are not being kept.</b> This browser has no room left for them, or does not let Keating store anything. They last until you close this page. Keating tries again each time you do something here.</p>;
}
