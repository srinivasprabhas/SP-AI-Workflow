import { parse } from 'yaml'
export const parseYaml = (text: string): unknown => parse(text)
export const bundleId = 'runtime-probe-vendor-1'
