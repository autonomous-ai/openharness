import { fileURLToPath } from 'node:url'
import { loadPackageDefinition, type GrpcObject, type ServiceClientConstructor } from '@grpc/grpc-js'
import { loadSync } from '@grpc/proto-loader'

/**
 * NVIDIA Riva's speech recognition service, from the protos vendored unchanged under `riva/` from
 * https://github.com/nvidia-riva/common at 268890b7286031a6d4950e34f7ce13ed0d4ce621 (MIT, LICENSE beside them).
 * The upstream `riva/proto/` folder is kept because riva_asr.proto imports its siblings by that path.
 * The protos are read at run time, so build.mjs copies them beside the built file.
 */
export function loadRivaAsr(root: string = fileURLToPath(new URL('./riva/', import.meta.url))): ServiceClientConstructor {
  const definition = loadSync('riva/proto/riva_asr.proto', {
    includeDirs: [root],
    keepCase: true,
    enums: String,
    longs: String,
    defaults: true,
    oneofs: true,
  })
  const asr = ((loadPackageDefinition(definition).nvidia as GrpcObject).riva as GrpcObject).asr as GrpcObject
  return asr.RivaSpeechRecognition as ServiceClientConstructor
}
