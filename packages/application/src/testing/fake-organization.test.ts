// The organization fake (M4g) passes its own contract suite, as the real adapter will.
import { MemoryOrganizationDevice } from './fakes';
import { organizationContract } from './index';

organizationContract(() => {
  const device = new MemoryOrganizationDevice();
  return {
    organization: device.tab(),
    make: () => device.tab(),
    plant: (value) => {
      device.record = value;
    },
  };
});
