/**
 * How a client runs a product — offered for SAP S/4HANA on the client product
 * screen. Mirrored in frontend `components/DeploymentModelChoice.tsx`.
 */
export const DEPLOYMENT_MODELS = ['PRIVATE_CLOUD', 'PUBLIC_CLOUD', 'ON_PREMISES'] as const;
export type DeploymentModel = (typeof DEPLOYMENT_MODELS)[number];

/**
 * Whether a product is SAP S/4HANA — the products that carry a deployment
 * model. Matched on the product name, exactly as the frontend's
 * `hasDeploymentModel` does, so server and screen agree.
 */
export const isS4Hana = (productName?: string | null) =>
  !!productName && /s\s*\/?\s*4\s*-?\s*hana/i.test(productName);
