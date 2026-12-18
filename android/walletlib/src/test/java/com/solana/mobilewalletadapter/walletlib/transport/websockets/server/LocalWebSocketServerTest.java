package com.solana.mobilewalletadapter.walletlib.transport.websockets.server;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;

import androidx.annotation.NonNull;
import androidx.test.core.app.ApplicationProvider;

import com.solana.mobilewalletadapter.common.protocol.MessageReceiver;
import com.solana.mobilewalletadapter.common.protocol.MessageSender;
import com.solana.mobilewalletadapter.walletlib.authorization.AuthIssuerConfig;
import com.solana.mobilewalletadapter.walletlib.protocol.MobileWalletAdapterConfig;
import com.solana.mobilewalletadapter.walletlib.scenario.LocalScenario;
import com.solana.mobilewalletadapter.walletlib.scenario.LocalWebSocketServerScenario;

import org.java_websocket.WebSocket;
import org.java_websocket.drafts.Draft_6455;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.io.IOException;
import java.lang.reflect.Proxy;

@RunWith(RobolectricTestRunner.class)
public class LocalWebSocketServerTest {

    private MessageSender mSender;

    @Test
    public void testSendOnUnopenedConnectionThrowsIOException() {
        final LocalScenario.Callbacks callbacks = (LocalScenario.Callbacks) Proxy.newProxyInstance(
                LocalScenario.Callbacks.class.getClassLoader(),
                new Class<?>[] { LocalScenario.Callbacks.class },
                (proxy, method, args) -> null);
        final MobileWalletAdapterConfig config = new MobileWalletAdapterConfig(
                1, 1, new Object[] { "legacy" }, 0L, new String[] {});
        final LocalWebSocketServerScenario scenario = new LocalWebSocketServerScenario(
                ApplicationProvider.getApplicationContext(), config, new AuthIssuerConfig("Test"),
                callbacks, new byte[0], 1) {
            @Override
            public MessageReceiver createMessageReceiver() {
                return new MessageReceiver() {
                    @Override
                    public void receiverConnected(@NonNull MessageSender messageSender) {
                        mSender = messageSender;
                    }

                    @Override
                    public void receiverDisconnected() {}

                    @Override
                    public void receiverMessageReceived(@NonNull byte[] payload) {}
                };
            }
        };
        final LocalWebSocketServer server = new LocalWebSocketServer(scenario,
                new LocalWebSocketServer.Callbacks() {
                    @Override
                    public void onStarted() {}

                    @Override
                    public void onFatalError() {}
                });
        final WebSocket ws = server.getWebSocketFactory().createWebSocket(server, new Draft_6455());

        server.onOpen(ws, null);

        assertNotNull(mSender);
        assertThrows(IOException.class, () -> mSender.send(new byte[] { 1 }));
    }
}
