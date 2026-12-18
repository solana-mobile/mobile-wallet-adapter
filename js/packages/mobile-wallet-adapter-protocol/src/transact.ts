import { fromUint8Array, toUint8Array } from './base64Utils.js';
import createHelloReq from './createHelloReq.js';
import { createMobileWalletProxy } from './createMobileWalletProxy.js';
import { SEQUENCE_NUMBER_BYTES } from './createSequenceNumberVector.js';
import { ENCODED_PUBLIC_KEY_LENGTH_BYTES } from './encryptedMessage.js';
import {
    SolanaMobileWalletAdapterError,
    SolanaMobileWalletAdapterErrorCode,
    SolanaMobileWalletAdapterProtocolError,
} from './errors.js';
import generateAssociationKeypair from './generateAssociationKeypair.js';
import generateECDHKeypair from './generateECDHKeypair.js';
import { getRemoteAssociateAndroidIntentURL } from './getAssociateAndroidIntentURL.js';
import { decryptJsonRpcMessage, encryptJsonRpcMessage } from './jsonRpcMessage.js';
import {
    createNostrEvent,
    deriveSessionIdentifier,
    generateNostrKeypair,
    NOSTR_EVENT_KIND_MWA,
    type NostrEvent,
    verifyNostrEvent,
} from './nostr.js';
import parseHelloRsp, { SharedSecret } from './parseHelloRsp.js';
import parseSessionProps from './parseSessionProps.js';
import { startNostrSession, startSession } from './startSession.js';
import {
    AssociationKeypair,
    MobileWallet,
    NostrWalletAssociationConfig,
    RemoteScenario,
    RemoteWalletAssociationConfig,
    Scenario,
    SessionProperties,
    WalletAssociationConfig,
} from './types.js';
import { recordVersion } from './version.js';

const WEBSOCKET_CONNECTION_CONFIG = {
    /**
     * 300 milliseconds is a generally accepted threshold for what someone
     * would consider an acceptable response time for a user interface
     * after having performed a low-attention tapping task. We set the initial
     * interval at which we wait for the wallet to set up the websocket at
     * half this, as per the Nyquist frequency, with a progressive backoff
     * sequence from there. The total wait time is 30s, which allows for the
     * user to be presented with a disambiguation dialog, select a wallet, and
     * for the wallet app to subsequently start.
     */
    retryDelayScheduleMs: [150, 150, 200, 500, 500, 750, 750, 1000],
    timeoutMs: 30000,
} as const;
const NOSTR_SUBSCRIPTION_REFRESH_INTERVAL_MS = 30000;
const WEBSOCKET_PROTOCOL_BINARY = 'com.solana.mobilewalletadapter.v1';
const WEBSOCKET_PROTOCOL_BASE64 = 'com.solana.mobilewalletadapter.v1.base64';
type PROTOCOL_ENCODING = 'binary' | 'base64';

type JsonResponsePromises<T> = Record<
    number,
    Readonly<{ resolve: (value?: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void }>
>;

type State =
    | { __type: 'connecting'; associationKeypair: AssociationKeypair }
    | { __type: 'connected'; sharedSecret: SharedSecret; sessionProperties: SessionProperties }
    | { __type: 'hello_req_sent'; associationPublicKey: CryptoKey; ecdhPrivateKey: CryptoKey }
    | { __type: 'disconnected' };

type RemoteState = State | { __type: 'reflector_id_received'; reflectorId: Uint8Array };

type NostrState =
    | State
    | { __type: 'subscribed'; dappNostrPrivateKey: Uint8Array; dappNostrPubkey: string; sessionIdentifier: string };

function assertSecureContext() {
    if (typeof window === 'undefined' || window.isSecureContext !== true) {
        throw new SolanaMobileWalletAdapterError(
            SolanaMobileWalletAdapterErrorCode.ERROR_SECURE_CONTEXT_REQUIRED,
            'The mobile wallet adapter protocol must be used in a secure context (`https`).',
        );
    }
}

function assertSecureEndpointSpecificURI(walletUriBase: string) {
    let url: URL;
    try {
        url = new URL(walletUriBase);
    } catch {
        throw new SolanaMobileWalletAdapterError(
            SolanaMobileWalletAdapterErrorCode.ERROR_FORBIDDEN_WALLET_BASE_URL,
            'Invalid base URL supplied by wallet',
        );
    }
    if (url.protocol !== 'https:') {
        throw new SolanaMobileWalletAdapterError(
            SolanaMobileWalletAdapterErrorCode.ERROR_FORBIDDEN_WALLET_BASE_URL,
            'Base URLs supplied by wallets must be valid `https` URLs',
        );
    }
}

function getSequenceNumberFromByteArray(byteArray: ArrayBuffer): number {
    const view = new DataView(byteArray);
    return view.getUint32(0, /* littleEndian */ false);
}

function decodeVarLong(byteArray: ArrayBuffer): { value: number; offset: number } {
    const bytes = new Uint8Array(byteArray);
    const l = byteArray.byteLength;
    const limit = 10;
    let value = 0,
        offset = 0,
        b;
    do {
        if (offset >= l || offset > limit) throw new RangeError('Failed to decode varint');
        b = bytes[offset++];
        value |= (b & 0x7f) << (7 * offset);
    } while (b >= 0x80);

    return { value, offset };
}

function getReflectorIdFromByteArray(byteArray: ArrayBuffer): Uint8Array {
    const { value: length, offset } = decodeVarLong(byteArray);
    return new Uint8Array(byteArray.slice(offset, offset + length));
}

export async function transact<TReturn>(
    callback: (wallet: MobileWallet) => TReturn,
    config?: WalletAssociationConfig,
): Promise<TReturn> {
    recordVersion();
    const { wallet, close } = await startScenario(config);
    try {
        return await callback(await wallet);
    } finally {
        close();
    }
}

export async function startScenario(config?: WalletAssociationConfig): Promise<Scenario> {
    recordVersion();
    assertSecureContext();
    const associationKeypair = await generateAssociationKeypair();
    const sessionPort = await startSession(associationKeypair.publicKey, config?.baseUri);
    const websocketURL = `ws://localhost:${sessionPort}/solana-wallet`;
    let connectionStartTime: number;
    const getNextRetryDelayMs = (() => {
        const schedule = [...WEBSOCKET_CONNECTION_CONFIG.retryDelayScheduleMs];
        return () => (schedule.length > 1 ? (schedule.shift() as number) : schedule[0]);
    })();
    let nextJsonRpcMessageId = 1;
    let lastKnownInboundSequenceNumber = 0;
    let state: State = { __type: 'disconnected' };
    let socket: WebSocket;
    let sessionEstablished = false;
    let handleForceClose: () => void;
    return {
        close: () => {
            socket.close();
            handleForceClose();
        },
        wallet: new Promise((resolve, reject) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const jsonRpcResponsePromises: JsonResponsePromises<any> = {};
            const rejectPendingRequests = (reason: unknown) => {
                for (const id of Object.keys(jsonRpcResponsePromises)) {
                    const numericId = Number(id);
                    const responsePromise = jsonRpcResponsePromises[numericId];
                    delete jsonRpcResponsePromises[numericId];
                    responsePromise.reject(reason);
                }
            };
            const handleOpen = async () => {
                if (state.__type !== 'connecting') {
                    console.warn(
                        'Expected adapter state to be `connecting` at the moment the websocket opens. ' +
                            `Got \`${state.__type}\`.`,
                    );
                    return;
                }
                socket.removeEventListener('open', handleOpen);

                // previous versions of this library and walletlib incorrectly implemented the MWA session
                // establishment protocol for local connections. The dapp is supposed to wait for the
                // APP_PING message before sending the HELLO_REQ. Instead, the dapp was sending the HELLO_REQ
                // immediately upon connection to the websocket server regardless of wether or not an
                // APP_PING was sent by the wallet/websocket server. We must continue to support this behavior
                // in case the user is using a wallet that has not updated their walletlib implementation.
                const { associationKeypair } = state;
                const ecdhKeypair = await generateECDHKeypair();
                socket.send(await createHelloReq(ecdhKeypair.publicKey, associationKeypair.privateKey));
                state = {
                    __type: 'hello_req_sent',
                    associationPublicKey: associationKeypair.publicKey,
                    ecdhPrivateKey: ecdhKeypair.privateKey,
                };
            };
            const handleClose = (evt: CloseEvent) => {
                if (evt.wasClean) {
                    state = { __type: 'disconnected' };
                } else {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            `The wallet session dropped unexpectedly (${evt.code}: ${evt.reason}).`,
                            { closeEvent: evt },
                        ),
                    );
                }
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        `The wallet session closed before a response was received (${evt.code}: ${evt.reason}).`,
                        { closeEvent: evt },
                    ),
                );
                disposeSocket();
            };
            const handleError = async (_evt: Event) => {
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        'The wallet session encountered a transport error before a response was received.',
                        { closeEvent: new CloseEvent('transport error') },
                    ),
                );
                disposeSocket();
                if (Date.now() - connectionStartTime >= WEBSOCKET_CONNECTION_CONFIG.timeoutMs) {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_TIMEOUT,
                            `Failed to connect to the wallet websocket at ${websocketURL}.`,
                        ),
                    );
                } else {
                    await new Promise((resolve) => {
                        const retryDelayMs = getNextRetryDelayMs();
                        retryWaitTimeoutId = window.setTimeout(resolve, retryDelayMs);
                    });
                    attemptSocketConnection();
                }
            };
            const handleMessage = async (evt: MessageEvent<Blob>) => {
                const responseBuffer = await evt.data.arrayBuffer();
                switch (state.__type) {
                    case 'connecting': {
                        if (responseBuffer.byteLength !== 0) {
                            reject(
                                new SolanaMobileWalletAdapterError(
                                    SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                    'Encountered unexpected message while connecting',
                                ),
                            );
                            return;
                        }
                        const ecdhKeypair = await generateECDHKeypair();
                        socket.send(await createHelloReq(ecdhKeypair.publicKey, associationKeypair.privateKey));
                        state = {
                            __type: 'hello_req_sent',
                            associationPublicKey: associationKeypair.publicKey,
                            ecdhPrivateKey: ecdhKeypair.privateKey,
                        };
                        break;
                    }
                    case 'connected':
                        if (responseBuffer.byteLength === 0) break;
                        try {
                            const sequenceNumberVector = responseBuffer.slice(0, SEQUENCE_NUMBER_BYTES);
                            const sequenceNumber = getSequenceNumberFromByteArray(sequenceNumberVector);
                            if (sequenceNumber !== lastKnownInboundSequenceNumber + 1) {
                                // with an invalid sequence number we cannot decrypt the message, and therefore
                                // cannot get a promise to reject. All we can do is throw an error here.
                                throw new SolanaMobileWalletAdapterError(
                                    SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                    'Encrypted message has invalid sequence number',
                                );
                            }
                            lastKnownInboundSequenceNumber = sequenceNumber;
                            const jsonRpcMessage = await decryptJsonRpcMessage(responseBuffer, state.sharedSecret);
                            const responsePromise = jsonRpcResponsePromises[jsonRpcMessage.id];
                            if (!responsePromise) break;
                            delete jsonRpcResponsePromises[jsonRpcMessage.id];
                            responsePromise.resolve(jsonRpcMessage.result);
                        } catch (e) {
                            if (e instanceof SolanaMobileWalletAdapterProtocolError) {
                                const responsePromise = jsonRpcResponsePromises[e.jsonRpcMessageId];
                                if (!responsePromise) break;
                                delete jsonRpcResponsePromises[e.jsonRpcMessageId];
                                responsePromise.reject(e);
                            } else {
                                rejectPendingRequests(e);
                                socket.close();
                            }
                        }
                        break;
                    case 'hello_req_sent': {
                        // if we receive an APP_PING message (empty message), resend the HELLO_REQ (see above)
                        if (responseBuffer.byteLength === 0) {
                            const ecdhKeypair = await generateECDHKeypair();
                            socket.send(await createHelloReq(ecdhKeypair.publicKey, associationKeypair.privateKey));
                            state = {
                                __type: 'hello_req_sent',
                                associationPublicKey: associationKeypair.publicKey,
                                ecdhPrivateKey: ecdhKeypair.privateKey,
                            };
                            break;
                        }
                        const sharedSecret = await parseHelloRsp(
                            responseBuffer,
                            state.associationPublicKey,
                            state.ecdhPrivateKey,
                        );
                        const sessionPropertiesBuffer = responseBuffer.slice(ENCODED_PUBLIC_KEY_LENGTH_BYTES);
                        const sessionProperties =
                            sessionPropertiesBuffer.byteLength !== 0
                                ? await (async () => {
                                      const sequenceNumberVector = sessionPropertiesBuffer.slice(
                                          0,
                                          SEQUENCE_NUMBER_BYTES,
                                      );
                                      const sequenceNumber = getSequenceNumberFromByteArray(sequenceNumberVector);
                                      if (sequenceNumber !== lastKnownInboundSequenceNumber + 1) {
                                          reject(
                                              new SolanaMobileWalletAdapterError(
                                                  SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                                  'Encrypted message has invalid sequence number',
                                              ),
                                          );
                                          socket.close();
                                          return <SessionProperties>{ protocol_version: 'v1' };
                                      }
                                      lastKnownInboundSequenceNumber = sequenceNumber;
                                      return parseSessionProps(sessionPropertiesBuffer, sharedSecret);
                                  })()
                                : <SessionProperties>{ protocol_version: 'legacy' };
                        state = { __type: 'connected', sharedSecret, sessionProperties };
                        const wallet = createMobileWalletProxy(
                            sessionProperties.protocol_version,
                            async (method, params) => {
                                const id = nextJsonRpcMessageId++;
                                socket.send(
                                    await encryptJsonRpcMessage(
                                        {
                                            id,
                                            jsonrpc: '2.0' as const,
                                            method,
                                            params: params ?? {},
                                        },
                                        sharedSecret,
                                    ),
                                );
                                return new Promise((resolve, reject) => {
                                    jsonRpcResponsePromises[id] = {
                                        resolve(result) {
                                            switch (method) {
                                                case 'authorize':
                                                case 'reauthorize': {
                                                    const { wallet_uri_base } = result as Awaited<
                                                        ReturnType<MobileWallet['authorize' | 'reauthorize']>
                                                    >;
                                                    if (wallet_uri_base != null) {
                                                        try {
                                                            assertSecureEndpointSpecificURI(wallet_uri_base);
                                                        } catch (e) {
                                                            reject(e);
                                                            return;
                                                        }
                                                    }
                                                    break;
                                                }
                                            }
                                            resolve(result);
                                        },
                                        reject,
                                    };
                                });
                            },
                        );
                        sessionEstablished = true;
                        try {
                            resolve(wallet);
                        } catch (e) {
                            reject(e);
                        }
                        break;
                    }
                }
            };
            handleForceClose = () => {
                socket.removeEventListener('message', handleMessage);
                disposeSocket();
                if (!sessionEstablished) {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            `The wallet session was closed before connection.`,
                            { closeEvent: new CloseEvent('socket was closed before connection') },
                        ),
                    );
                }
            };
            let disposeSocket: () => void;
            let retryWaitTimeoutId: number;
            const attemptSocketConnection = () => {
                if (disposeSocket) {
                    disposeSocket();
                }
                state = { __type: 'connecting', associationKeypair };
                if (connectionStartTime === undefined) {
                    connectionStartTime = Date.now();
                }
                socket = new WebSocket(websocketURL, [WEBSOCKET_PROTOCOL_BINARY]);
                socket.addEventListener('open', handleOpen);
                socket.addEventListener('close', handleClose);
                socket.addEventListener('error', handleError);
                socket.addEventListener('message', handleMessage);
                disposeSocket = () => {
                    window.clearTimeout(retryWaitTimeoutId);
                    socket.removeEventListener('open', handleOpen);
                    socket.removeEventListener('close', handleClose);
                    socket.removeEventListener('error', handleError);
                    socket.removeEventListener('message', handleMessage);
                };
            };
            attemptSocketConnection();
        }),
    };
}

export async function startRemoteScenario(config: RemoteWalletAssociationConfig): Promise<RemoteScenario> {
    recordVersion();
    assertSecureContext();
    const associationKeypair = await generateAssociationKeypair();
    const websocketURL = `wss://${config?.remoteHostAuthority}/reflect`;
    let connectionStartTime: number;
    const getNextRetryDelayMs = (() => {
        const schedule = [...WEBSOCKET_CONNECTION_CONFIG.retryDelayScheduleMs];
        return () => (schedule.length > 1 ? (schedule.shift() as number) : schedule[0]);
    })();
    let nextJsonRpcMessageId = 1;
    let lastKnownInboundSequenceNumber = 0;
    let encoding: PROTOCOL_ENCODING;
    let state: RemoteState = { __type: 'disconnected' };
    let socket: WebSocket;
    let disposeSocket: () => void;
    const decodeBytes = async (evt: MessageEvent<string | Blob>) => {
        if (encoding == 'base64') {
            // base64 encoding
            const message = (await evt.data) as string;
            return toUint8Array(message).buffer as ArrayBuffer;
        } else {
            return await (evt.data as Blob).arrayBuffer();
        }
    };
    // Reflector Connection Phase
    // here we connect to the reflector and wait for the REFLECTOR_ID message
    // so we build the association URL and return that back to the caller
    const associationUrl = await new Promise<URL>((resolve, reject) => {
        const handleOpen = async () => {
            if (state.__type !== 'connecting') {
                console.warn(
                    'Expected adapter state to be `connecting` at the moment the websocket opens. ' +
                        `Got \`${state.__type}\`.`,
                );
                return;
            }
            if (socket.protocol.includes(WEBSOCKET_PROTOCOL_BASE64)) {
                encoding = 'base64';
            } else {
                encoding = 'binary';
            }
            socket.removeEventListener('open', handleOpen);
        };
        const handleClose = (evt: CloseEvent) => {
            if (evt.wasClean) {
                state = { __type: 'disconnected' };
            } else {
                reject(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        `The wallet session dropped unexpectedly (${evt.code}: ${evt.reason}).`,
                        { closeEvent: evt },
                    ),
                );
            }
            disposeSocket();
        };
        const handleError = async (_evt: Event) => {
            disposeSocket();
            if (Date.now() - connectionStartTime >= WEBSOCKET_CONNECTION_CONFIG.timeoutMs) {
                reject(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_TIMEOUT,
                        `Failed to connect to the wallet websocket at ${websocketURL}.`,
                    ),
                );
            } else {
                await new Promise((resolve) => {
                    const retryDelayMs = getNextRetryDelayMs();
                    retryWaitTimeoutId = window.setTimeout(resolve, retryDelayMs);
                });
                attemptSocketConnection();
            }
        };
        const handleReflectorIdMessage = async (evt: MessageEvent<string | Blob>) => {
            const responseBuffer = await decodeBytes(evt);
            if (state.__type === 'connecting') {
                if (responseBuffer.byteLength == 0) {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                            'Encountered unexpected message while connecting',
                        ),
                    );
                    socket.close();
                    return;
                }
                const reflectorId = getReflectorIdFromByteArray(responseBuffer);
                state = {
                    __type: 'reflector_id_received',
                    reflectorId: reflectorId,
                };
                const associationUrl = await getRemoteAssociateAndroidIntentURL(
                    associationKeypair.publicKey,
                    config.remoteHostAuthority,
                    reflectorId,
                    config?.baseUri,
                );
                socket.removeEventListener('message', handleReflectorIdMessage);
                resolve(associationUrl);
            }
        };
        let retryWaitTimeoutId: number;
        const attemptSocketConnection = () => {
            if (disposeSocket) {
                disposeSocket();
            }
            state = { __type: 'connecting', associationKeypair };
            if (connectionStartTime === undefined) {
                connectionStartTime = Date.now();
            }
            socket = new WebSocket(websocketURL, [WEBSOCKET_PROTOCOL_BINARY, WEBSOCKET_PROTOCOL_BASE64]);
            socket.addEventListener('open', handleOpen);
            socket.addEventListener('close', handleClose);
            socket.addEventListener('error', handleError);
            socket.addEventListener('message', handleReflectorIdMessage);
            disposeSocket = () => {
                window.clearTimeout(retryWaitTimeoutId);
                socket.removeEventListener('open', handleOpen);
                socket.removeEventListener('close', handleClose);
                socket.removeEventListener('error', handleError);
                socket.removeEventListener('message', handleReflectorIdMessage);
            };
        };
        attemptSocketConnection();
    });
    // Wallet Connection Phase
    // here we return the association URL (containing the reflector ID) to the caller +
    // a promise that will resolve the MobileWallet object once the wallet connects.
    let sessionEstablished = false;
    let handleClose: () => void;
    return {
        associationUrl,
        close: () => {
            socket.close();
            handleClose();
        },
        wallet: new Promise((resolve, reject) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const jsonRpcResponsePromises: JsonResponsePromises<any> = {};
            const rejectPendingRequests = (reason: unknown) => {
                for (const id of Object.keys(jsonRpcResponsePromises)) {
                    const numericId = Number(id);
                    const responsePromise = jsonRpcResponsePromises[numericId];
                    delete jsonRpcResponsePromises[numericId];
                    responsePromise.reject(reason);
                }
            };
            const handleMessage = async (evt: MessageEvent<string | Blob>) => {
                const responseBuffer = await decodeBytes(evt);
                switch (state.__type) {
                    case 'reflector_id_received': {
                        if (responseBuffer.byteLength !== 0) {
                            reject(
                                new SolanaMobileWalletAdapterError(
                                    SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                    'Encountered unexpected message while awaiting reflection',
                                ),
                            );
                            socket.close();
                            return;
                        }
                        const ecdhKeypair = await generateECDHKeypair();
                        const binaryMsg = await createHelloReq(ecdhKeypair.publicKey, associationKeypair.privateKey);
                        if (encoding == 'base64') {
                            socket.send(fromUint8Array(binaryMsg));
                        } else {
                            socket.send(binaryMsg);
                        }
                        state = {
                            __type: 'hello_req_sent',
                            associationPublicKey: associationKeypair.publicKey,
                            ecdhPrivateKey: ecdhKeypair.privateKey,
                        };
                        break;
                    }
                    case 'connected':
                        if (responseBuffer.byteLength === 0) break;
                        try {
                            const sequenceNumberVector = responseBuffer.slice(0, SEQUENCE_NUMBER_BYTES);
                            const sequenceNumber = getSequenceNumberFromByteArray(sequenceNumberVector);
                            if (sequenceNumber !== lastKnownInboundSequenceNumber + 1) {
                                // with an invalid sequence number we cannot decrypt the message, and therefore
                                // cannot get a promise to reject. All we can do is throw an error here.
                                throw new SolanaMobileWalletAdapterError(
                                    SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                    'Encrypted message has invalid sequence number',
                                );
                            }
                            lastKnownInboundSequenceNumber = sequenceNumber;
                            const jsonRpcMessage = await decryptJsonRpcMessage(responseBuffer, state.sharedSecret);
                            const responsePromise = jsonRpcResponsePromises[jsonRpcMessage.id];
                            if (!responsePromise) break;
                            delete jsonRpcResponsePromises[jsonRpcMessage.id];
                            responsePromise.resolve(jsonRpcMessage.result);
                        } catch (e) {
                            if (e instanceof SolanaMobileWalletAdapterProtocolError) {
                                const responsePromise = jsonRpcResponsePromises[e.jsonRpcMessageId];
                                if (!responsePromise) break;
                                delete jsonRpcResponsePromises[e.jsonRpcMessageId];
                                responsePromise.reject(e);
                            } else {
                                rejectPendingRequests(e);
                                socket.close();
                            }
                        }
                        break;
                    case 'hello_req_sent': {
                        const sharedSecret = await parseHelloRsp(
                            responseBuffer,
                            state.associationPublicKey,
                            state.ecdhPrivateKey,
                        );
                        const sessionPropertiesBuffer = responseBuffer.slice(ENCODED_PUBLIC_KEY_LENGTH_BYTES);
                        const sessionProperties =
                            sessionPropertiesBuffer.byteLength !== 0
                                ? await (async () => {
                                      const sequenceNumberVector = sessionPropertiesBuffer.slice(
                                          0,
                                          SEQUENCE_NUMBER_BYTES,
                                      );
                                      const sequenceNumber = getSequenceNumberFromByteArray(sequenceNumberVector);
                                      if (sequenceNumber !== lastKnownInboundSequenceNumber + 1) {
                                          reject(
                                              new SolanaMobileWalletAdapterError(
                                                  SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                                  'Encrypted message has invalid sequence number',
                                              ),
                                          );
                                          socket.close();
                                          return <SessionProperties>{ protocol_version: 'v1' };
                                      }
                                      lastKnownInboundSequenceNumber = sequenceNumber;
                                      return parseSessionProps(sessionPropertiesBuffer, sharedSecret);
                                  })()
                                : <SessionProperties>{ protocol_version: 'legacy' };
                        state = { __type: 'connected', sharedSecret, sessionProperties };
                        const wallet = createMobileWalletProxy(
                            sessionProperties.protocol_version,
                            async (method, params) => {
                                const id = nextJsonRpcMessageId++;
                                const binaryMsg = await encryptJsonRpcMessage(
                                    {
                                        id,
                                        jsonrpc: '2.0' as const,
                                        method,
                                        params: params ?? {},
                                    },
                                    sharedSecret,
                                );
                                if (encoding == 'base64') {
                                    socket.send(fromUint8Array(binaryMsg));
                                } else {
                                    socket.send(binaryMsg);
                                }
                                return new Promise((resolve, reject) => {
                                    jsonRpcResponsePromises[id] = {
                                        resolve(result) {
                                            switch (method) {
                                                case 'authorize':
                                                case 'reauthorize': {
                                                    const { wallet_uri_base } = result as Awaited<
                                                        ReturnType<MobileWallet['authorize' | 'reauthorize']>
                                                    >;
                                                    if (wallet_uri_base != null) {
                                                        try {
                                                            assertSecureEndpointSpecificURI(wallet_uri_base);
                                                        } catch (e) {
                                                            reject(e);
                                                            return;
                                                        }
                                                    }
                                                    break;
                                                }
                                            }
                                            resolve(result);
                                        },
                                        reject,
                                    };
                                });
                            },
                        );
                        sessionEstablished = true;
                        try {
                            resolve(wallet);
                        } catch (e) {
                            reject(e);
                        }
                        break;
                    }
                }
            };
            socket.addEventListener('message', handleMessage);
            socket.addEventListener('close', () =>
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        'The wallet session closed before a response was received.',
                        { closeEvent: new CloseEvent('session closed') },
                    ),
                ),
            );
            socket.addEventListener('error', () =>
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        'The wallet session encountered a transport error before a response was received.',
                        { closeEvent: new CloseEvent('transport error') },
                    ),
                ),
            );
            handleClose = () => {
                socket.removeEventListener('message', handleMessage);
                disposeSocket();
                if (!sessionEstablished) {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            `The wallet session was closed before connection.`,
                            { closeEvent: new CloseEvent('socket was closed before connection') },
                        ),
                    );
                }
            };
        }),
    };
}

export async function startNostrScenario(config: NostrWalletAssociationConfig): Promise<Scenario | RemoteScenario> {
    recordVersion();
    assertSecureContext();
    const associationKeypair = await generateAssociationKeypair();
    const { privateKey: dappNostrPrivateKey, publicKey: dappNostrPubkey } = generateNostrKeypair();
    const associationUrl = await startNostrSession(
        associationKeypair.publicKey,
        config.connectionType,
        config.relayDomain,
        dappNostrPubkey,
        config.baseUri,
    );
    const sessionIdentifier = await deriveSessionIdentifier(associationKeypair.publicKey);
    const subscriptionId = crypto.randomUUID();
    const subscriptionRequest = JSON.stringify([
        'REQ',
        subscriptionId,
        { kinds: [NOSTR_EVENT_KIND_MWA], '#d': [sessionIdentifier] },
    ]);
    const webSocketURL = `wss://${config.relayDomain}`;
    const connectionStartTime = Date.now();
    const getNextRetryDelayMs = (() => {
        const schedule = [...WEBSOCKET_CONNECTION_CONFIG.retryDelayScheduleMs];
        return () => (schedule.length > 1 ? (schedule.shift() as number) : schedule[0]);
    })();
    let nextJsonRpcMessageId = 1;
    let lastKnownInboundSequenceNumber = 0;
    let state: NostrState & { walletNostrPubkey?: string } = { __type: 'disconnected' };
    let socket: WebSocket;
    let sessionEstablished = false;
    let handleForceClose: () => void;
    const sendNostrEvent = (content: string, walletPubkey: string) => {
        const event = createNostrEvent(
            NOSTR_EVENT_KIND_MWA,
            content,
            [
                ['d', sessionIdentifier],
                ['p', walletPubkey],
            ],
            dappNostrPrivateKey,
        );
        socket.send(JSON.stringify(['EVENT', event]));
    };
    const doClose = () => {
        if (state.__type == 'connected' || state.__type == 'hello_req_sent') {
            const event = createNostrEvent(
                NOSTR_EVENT_KIND_MWA,
                '',
                [
                    ['d', sessionIdentifier],
                    ['p', state.walletNostrPubkey!],
                    ['msg', 'SESSION_END'],
                ],
                dappNostrPrivateKey,
            );
            socket.send(JSON.stringify(['EVENT', event]));
        }
        socket.close();
    };

    const scenario = {
        close: () => {
            doClose();
            handleForceClose();
        },
        wallet: new Promise<MobileWallet>((resolve, reject) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const jsonRpcResponsePromises: JsonResponsePromises<any> = {};
            let subscriptionRefreshIntervalId: number | undefined;
            const rejectPendingRequests = (reason: unknown) => {
                for (const id of Object.keys(jsonRpcResponsePromises)) {
                    const numericId = Number(id);
                    const responsePromise = jsonRpcResponsePromises[numericId];
                    delete jsonRpcResponsePromises[numericId];
                    responsePromise.reject(reason);
                }
            };
            const handleOpen = async () => {
                if (state.__type !== 'connecting') {
                    console.warn(
                        'Expected adapter state to be `connecting` at the moment the websocket opens. ' +
                            `Got \`${state.__type}\`.`,
                    );
                    return;
                }
                socket.removeEventListener('open', handleOpen);
                socket.send(subscriptionRequest);
                subscriptionRefreshIntervalId = window.setInterval(() => {
                    if (Object.keys(jsonRpcResponsePromises).length > 0) socket.send(subscriptionRequest);
                }, NOSTR_SUBSCRIPTION_REFRESH_INTERVAL_MS);
                state = {
                    __type: 'subscribed',
                    dappNostrPrivateKey,
                    dappNostrPubkey,
                    sessionIdentifier,
                };
            };
            const handleClose = (evt: CloseEvent) => {
                if (evt.wasClean) {
                    state = { __type: 'disconnected' };
                } else {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            `The Nostr subscription dropped unexpectedly (${evt.code}: ${evt.reason}).`,
                            { closeEvent: evt },
                        ),
                    );
                }
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        `The wallet session closed before a response was received (${evt.code}: ${evt.reason}).`,
                        { closeEvent: evt },
                    ),
                );
                disposeSocket();
            };
            const handleError = async () => {
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        'The wallet session encountered a transport error before a response was received.',
                        { closeEvent: new CloseEvent('transport error') },
                    ),
                );
                disposeSocket();
                if (Date.now() - connectionStartTime >= WEBSOCKET_CONNECTION_CONFIG.timeoutMs) {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_TIMEOUT,
                            `Failed to connect to the Nostr relay at ${config.relayDomain}.`,
                        ),
                    );
                } else {
                    await new Promise<void>((resolve) => {
                        const retryDelayMs = getNextRetryDelayMs();
                        retryWaitTimeoutId = window.setTimeout(resolve, retryDelayMs);
                    });
                    attemptSocketConnection();
                }
            };
            const handleMessage = async (evt: MessageEvent<string>) => {
                let msg: unknown[];
                try {
                    msg = JSON.parse(evt.data);
                    if (!Array.isArray(msg)) throw new Error();
                } catch {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                            'Invalid Nostr message received: ' + evt.data,
                        ),
                    );
                    doClose();
                    return;
                }

                const type = msg[0];
                if (type === 'CLOSED') {
                    rejectPendingRequests(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            'The Nostr relay closed the session subscription before a response was received.',
                            { closeEvent: new CloseEvent('session closed') },
                        ),
                    );
                    disposeSocket();
                } else if (type === 'EVENT') {
                    const event = msg[2] as NostrEvent;
                    if (!event || !verifyNostrEvent(event)) return;
                    if (
                        event.pubkey === state.walletNostrPubkey &&
                        event.tags.some(([name, value]) => name === 'msg' && value === 'SESSION_END')
                    ) {
                        const sessionEnded = new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            'The wallet ended the session.',
                            { closeEvent: new CloseEvent('session ended by wallet') },
                        );
                        reject(sessionEnded);
                        rejectPendingRequests(sessionEnded);
                        socket.close();
                        return;
                    }

                    switch (state.__type) {
                        case 'subscribed': {
                            if (event.content.length !== 0) {
                                reject(
                                    new SolanaMobileWalletAdapterError(
                                        SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                        'Encountered unexpected message while awaiting reflection',
                                    ),
                                );
                                doClose();
                                return;
                            }
                            const walletNostrPubkey = event.pubkey;
                            const ecdhKeypair = await generateECDHKeypair();
                            const helloReq = await createHelloReq(ecdhKeypair.publicKey, associationKeypair.privateKey);
                            const base64Content = fromUint8Array(helloReq);
                            sendNostrEvent(base64Content, walletNostrPubkey);
                            state = {
                                __type: 'hello_req_sent',
                                associationPublicKey: associationKeypair.publicKey,
                                ecdhPrivateKey: ecdhKeypair.privateKey,
                                walletNostrPubkey: walletNostrPubkey,
                            };
                            break;
                        }
                        case 'hello_req_sent': {
                            if (event.pubkey !== state.walletNostrPubkey) return;
                            if (event.content === '') return;

                            const responseBuffer = toUint8Array(event.content).buffer as ArrayBuffer;
                            const sharedSecret = await parseHelloRsp(
                                responseBuffer,
                                state.associationPublicKey,
                                state.ecdhPrivateKey,
                            );
                            const sessionPropertiesBuffer = responseBuffer.slice(ENCODED_PUBLIC_KEY_LENGTH_BYTES);
                            const sessionProperties =
                                sessionPropertiesBuffer.byteLength !== 0
                                    ? await (async () => {
                                          const sequenceNumberVector = sessionPropertiesBuffer.slice(
                                              0,
                                              SEQUENCE_NUMBER_BYTES,
                                          );
                                          const sequenceNumber = getSequenceNumberFromByteArray(sequenceNumberVector);
                                          if (sequenceNumber !== lastKnownInboundSequenceNumber + 1) {
                                              reject(
                                                  new SolanaMobileWalletAdapterError(
                                                      SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                                      'Encrypted message has invalid sequence number',
                                                  ),
                                              );
                                              doClose();
                                              return <SessionProperties>{ protocol_version: 'v1' };
                                          }
                                          lastKnownInboundSequenceNumber = sequenceNumber;
                                          return parseSessionProps(sessionPropertiesBuffer, sharedSecret);
                                      })()
                                    : <SessionProperties>{ protocol_version: 'legacy' };
                            state = {
                                __type: 'connected',
                                sharedSecret,
                                sessionProperties,
                                walletNostrPubkey: state.walletNostrPubkey,
                            };
                            const wallet = createMobileWalletProxy(
                                sessionProperties.protocol_version,
                                async (method, params) => {
                                    const id = nextJsonRpcMessageId++;
                                    const binaryMsg = await encryptJsonRpcMessage(
                                        { id, jsonrpc: '2.0' as const, method, params: params ?? {} },
                                        sharedSecret,
                                    );
                                    sendNostrEvent(fromUint8Array(binaryMsg), state.walletNostrPubkey!);
                                    return new Promise((resolve, reject) => {
                                        jsonRpcResponsePromises[id] = {
                                            resolve(result) {
                                                switch (method) {
                                                    case 'authorize':
                                                    case 'reauthorize': {
                                                        const { wallet_uri_base } = result as Awaited<
                                                            ReturnType<MobileWallet['authorize' | 'reauthorize']>
                                                        >;
                                                        if (wallet_uri_base != null) {
                                                            try {
                                                                assertSecureEndpointSpecificURI(wallet_uri_base);
                                                            } catch (e) {
                                                                reject(e);
                                                                return;
                                                            }
                                                        }
                                                        break;
                                                    }
                                                }
                                                resolve(result);
                                            },
                                            reject,
                                        };
                                    });
                                },
                            );
                            sessionEstablished = true;
                            try {
                                resolve(wallet);
                            } catch (e) {
                                reject(e);
                            }
                            break;
                        }
                        case 'connected': {
                            if (event.pubkey !== state.walletNostrPubkey) return;
                            if (event.content === '') return;
                            try {
                                const responseBuffer = toUint8Array(event.content).buffer as ArrayBuffer;
                                const sequenceNumberVector = responseBuffer.slice(0, SEQUENCE_NUMBER_BYTES);
                                const sequenceNumber = getSequenceNumberFromByteArray(sequenceNumberVector);
                                if (sequenceNumber !== lastKnownInboundSequenceNumber + 1) {
                                    // with an invalid sequence number we cannot decrypt the message, and therefore
                                    // cannot get a promise to reject. All we can do is throw an error here.
                                    throw new SolanaMobileWalletAdapterError(
                                        SolanaMobileWalletAdapterErrorCode.ERROR_ILLEGAL_TRANSPORT_STATE,
                                        'Encrypted message has invalid sequence number',
                                    );
                                }
                                lastKnownInboundSequenceNumber = sequenceNumber;
                                const jsonRpcMessage = await decryptJsonRpcMessage(responseBuffer, state.sharedSecret);
                                const responsePromise = jsonRpcResponsePromises[jsonRpcMessage.id];
                                if (!responsePromise) break;
                                delete jsonRpcResponsePromises[jsonRpcMessage.id];
                                responsePromise.resolve(jsonRpcMessage.result);
                            } catch (e) {
                                if (e instanceof SolanaMobileWalletAdapterProtocolError) {
                                    const responsePromise = jsonRpcResponsePromises[e.jsonRpcMessageId];
                                    if (!responsePromise) break;
                                    delete jsonRpcResponsePromises[e.jsonRpcMessageId];
                                    responsePromise.reject(e);
                                } else {
                                    rejectPendingRequests(e);
                                    doClose();
                                }
                            }
                            break;
                        }
                    }
                }
            };
            handleForceClose = () => {
                socket.removeEventListener('message', handleMessage);
                disposeSocket();
                rejectPendingRequests(
                    new SolanaMobileWalletAdapterError(
                        SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                        'The wallet session was closed before a response was received.',
                        { closeEvent: new CloseEvent('session closed') },
                    ),
                );
                if (!sessionEstablished) {
                    reject(
                        new SolanaMobileWalletAdapterError(
                            SolanaMobileWalletAdapterErrorCode.ERROR_SESSION_CLOSED,
                            `The wallet session was closed before connection.`,
                            { closeEvent: new CloseEvent('socket was closed before connection') },
                        ),
                    );
                }
            };
            let disposeSocket: () => void;
            let retryWaitTimeoutId: number;
            const attemptSocketConnection = () => {
                if (disposeSocket) {
                    disposeSocket();
                }
                state = { __type: 'connecting', associationKeypair };
                socket = new WebSocket(webSocketURL);
                socket.addEventListener('open', handleOpen);
                socket.addEventListener('close', handleClose);
                socket.addEventListener('error', handleError);
                socket.addEventListener('message', handleMessage);
                disposeSocket = () => {
                    window.clearInterval(subscriptionRefreshIntervalId);
                    window.clearTimeout(retryWaitTimeoutId);
                    socket.removeEventListener('open', handleOpen);
                    socket.removeEventListener('close', handleClose);
                    socket.removeEventListener('error', handleError);
                    socket.removeEventListener('message', handleMessage);
                };
            };
            attemptSocketConnection();
        }),
    };

    if (config.connectionType == 'local') return scenario;
    else return { ...scenario, associationUrl };
}
