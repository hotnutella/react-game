import harbor from './assets/harbor-world.png';
import materialCrate from './assets/world/material-crate.svg';
import cargoCrate from './assets/world/cargo-crate.svg';
import lantern from './assets/world/signal-lantern.svg';
import packingBench from './assets/world/packing-bench.png';
import benchSite from './assets/world/bench-site.svg';
import toolRack from './assets/world/tool-rack.svg';
import courierPost from './assets/world/courier-post.svg';
import smoke from './assets/world/smoke.svg';
import workLight from './assets/world/work-light.svg';
import ripple from './assets/world/ripple.svg';
import deliveryBoat from './assets/world/delivery-boat.svg';
import spark from './assets/world/spark.svg';
import gull from './assets/world/gull.svg';
import body from './assets/world/crew-body.svg';
import leg from './assets/world/crew-leg.svg';
import arm from './assets/world/crew-arm.svg';
import hammer from './assets/world/hammer.svg';

export { harbor, materialCrate, cargoCrate, lantern, packingBench, benchSite, toolRack,
  courierPost, smoke, workLight, ripple, deliveryBoat, spark, gull, body, leg, arm, hammer };

// Keep the same public resource URLs for preloading, world sprites, and HUD icons.
// Gulls are decorative; every image that communicates gameplay is required.
export const HARBOR_IMAGE_REQUESTS = [
  ...[harbor, materialCrate, cargoCrate, lantern, packingBench, benchSite, toolRack,
    courierPost, smoke, workLight, ripple, deliveryBoat, spark, body, leg, arm, hammer]
    .map(url => ({ url, required: true })),
  { url: gull, required: false },
];
