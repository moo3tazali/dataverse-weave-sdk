// #region install-xrm-imports
import { defineForm } from 'dataverse-weave/xrm';
import { createXrmTestHost } from 'dataverse-weave/testing/xrm';
import { createXrmContext } from '../../../dataverse.generated/xrm.js';
// #endregion install-xrm-imports

export const xrmEntryPoints = { defineForm, createXrmTestHost, createXrmContext };
