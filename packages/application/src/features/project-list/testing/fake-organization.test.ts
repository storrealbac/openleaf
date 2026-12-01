// The organization fake (M4g) passes its own contract suite, as the real adapter will.
import { MemoryOrganizationDevice } from './memory-organization';
import { organizationContract } from './organization-contract';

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
