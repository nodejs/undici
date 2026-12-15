import { TLSSocket, ConnectionOptions } from 'node:tls'
import { IpcNetConnectOpts, Socket, TcpNetConnectOpts } from 'node:net'

export default buildConnector
declare function buildConnector (options?: buildConnector.BuildOptions): buildConnector.connector

declare namespace buildConnector {
  // Connect options undici rejects at runtime (they are harmful, silently
  // overridden per connection, or unknown to Node). See lib/core/connect.js
  // and https://github.com/nodejs/undici/issues/236.
  type RejectedConnectOptions =
    | 'allowHalfOpen'
    | 'ALPNProtocols'
    | 'port'
    | 'host'
    | 'socket'
    | 'localAddress'

  // Omit distributes over the union so every member keeps its own keys.
  type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

  export type BuildOptions = DistributiveOmit<
    (ConnectionOptions | TcpNetConnectOpts | IpcNetConnectOpts),
    RejectedConnectOptions
  > & {
    allowH2?: boolean;
    preferH2?: boolean;
    maxCachedSessions?: number | null;
    socketPath?: string | null;
    timeout?: number | null;
    port?: never;
    keepAlive?: boolean | null;
    keepAliveInitialDelay?: number | null;
    typeOfService?: number | null;
  }

  export interface Options {
    hostname: string
    host?: string
    protocol: string
    port: string
    servername?: string
    localAddress?: string | null
    socketPath?: string | null
    httpSocket?: Socket
  }

  export type Callback = (...args: CallbackArgs) => void
  type CallbackArgs = [null, Socket | TLSSocket] | [Error, null]

  export interface connector {
    (options: buildConnector.Options, callback: buildConnector.Callback): void
  }
}
