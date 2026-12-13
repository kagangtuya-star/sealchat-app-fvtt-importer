import { parse } from './parser.ts'
self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ result: await parse(data) })
  } catch (e) {
    self.postMessage({ error: String(e) })
  }
}
