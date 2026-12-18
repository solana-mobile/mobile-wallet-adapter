package com.solana.mobilewalletadapter.walletlib.scenario;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.test.core.app.ApplicationProvider;

import com.solana.mobilewalletadapter.common.crypto.ECDSAKeys;
import com.solana.mobilewalletadapter.common.crypto.ECDSASignatures;
import com.solana.mobilewalletadapter.common.protocol.MessageReceiver;
import com.solana.mobilewalletadapter.common.protocol.SessionProperties;
import com.solana.mobilewalletadapter.walletlib.authorization.AuthIssuerConfig;
import com.solana.mobilewalletadapter.walletlib.authorization.AuthRepository;
import com.solana.mobilewalletadapter.walletlib.protocol.MobileWalletAdapterConfig;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

@RunWith(RobolectricTestRunner.class)
public class LocalScenarioSessionAccountingTest {

    private final Map<String, AtomicInteger> mCalls = new ConcurrentHashMap<>();
    private KeyPair mAssociationKeyPair;
    private TestLocalScenario mScenario;

    private static class TestLocalScenario extends LocalScenario {
        TestLocalScenario(@NonNull Context context,
                          @NonNull MobileWalletAdapterConfig config,
                          @NonNull Callbacks callbacks,
                          @NonNull byte[] associationPublicKey) {
            super(context, config, new AuthIssuerConfig("Test"), callbacks, associationPublicKey,
                    () -> false, List.of(SessionProperties.ProtocolVersion.LEGACY),
                    () -> Uri.parse("data:image/png;base64,AAAA"));
        }

        @Override
        public void close() {}
    }

    @SuppressWarnings("unchecked")
    private <T> T countingProxy(@NonNull Class<T> type) {
        return (T) Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] { type },
                (proxy, method, args) -> {
                    mCalls.computeIfAbsent(method.getName(), k -> new AtomicInteger()).incrementAndGet();
                    return method.getReturnType() == boolean.class ? false : null;
                });
    }

    private int calls(@NonNull String method) {
        final AtomicInteger count = mCalls.get(method);
        return count != null ? count.get() : 0;
    }

    @Before
    public void setUp() throws Exception {
        mAssociationKeyPair = generateKeyPair();
        final MobileWalletAdapterConfig config = new MobileWalletAdapterConfig(
                1, 1, new Object[] { "legacy" }, 0L, new String[] {});
        mScenario = new TestLocalScenario(ApplicationProvider.getApplicationContext(), config,
                countingProxy(LocalScenario.Callbacks.class),
                ECDSAKeys.encodeP256PublicKey((ECPublicKey) mAssociationKeyPair.getPublic()));

        final Field authRepositoryField = BaseScenario.class.getDeclaredField("mAuthRepository");
        authRepositoryField.setAccessible(true);
        authRepositoryField.set(mScenario, countingProxy(AuthRepository.class));

        mScenario.startAsync();
    }

    @NonNull
    private static KeyPair generateKeyPair() throws Exception {
        final KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC");
        kpg.initialize(new ECGenParameterSpec("secp256r1"));
        return kpg.generateKeyPair();
    }

    @NonNull
    private byte[] createHelloReq() throws Exception {
        final byte[] publicKey = ECDSAKeys.encodeP256PublicKey((ECPublicKey) generateKeyPair().getPublic());
        final Signature ecdsaSignature = Signature.getInstance("SHA256withECDSA");
        ecdsaSignature.initSign(mAssociationKeyPair.getPrivate());
        ecdsaSignature.update(publicKey);
        final byte[] p1363Sig = ECDSASignatures.convertECP256SignatureDERtoP1363(ecdsaSignature.sign(), 0);
        final byte[] helloReq = Arrays.copyOf(publicKey, publicKey.length + p1363Sig.length);
        System.arraycopy(p1363Sig, 0, helloReq, publicKey.length, p1363Sig.length);
        return helloReq;
    }

    @NonNull
    private MessageReceiver connect() {
        final MessageReceiver session = mScenario.createMessageReceiver();
        session.receiverConnected(message -> {});
        return session;
    }

    @NonNull
    private MessageReceiver connectAndEstablish() throws Exception {
        final MessageReceiver session = connect();
        session.receiverMessageReceived(createHelloReq());
        return session;
    }

    private void connectAndDisconnectWithoutEstablishing() {
        connect().receiverDisconnected();
    }

    private void connectWithInvalidHelloReq() throws Exception {
        final byte[] helloReq = createHelloReq();
        helloReq[helloReq.length - 1] ^= 0x01; // signature no longer matches
        connect().receiverMessageReceived(helloReq);
    }

    private void waitForIoThread() throws InterruptedException {
        final CountDownLatch latch = new CountDownLatch(1);
        mScenario.mIoHandler.post(latch::countDown);
        assertTrue(latch.await(5, TimeUnit.SECONDS));
    }

    @Test
    public void testUnestablishedConnectionsDuringSessionDoNotEndServing() throws Exception {
        final MessageReceiver session = connectAndEstablish();
        waitForIoThread();
        assertEquals(1, calls("onScenarioServingClients"));

        connectAndDisconnectWithoutEstablishing();
        connectWithInvalidHelloReq();
        waitForIoThread();

        assertEquals(0, calls("onScenarioServingComplete"));
        assertEquals(0, calls("stop"));

        session.receiverDisconnected();
        waitForIoThread();

        assertEquals(1, calls("onScenarioServingComplete"));
        assertEquals(1, calls("stop"));
    }

    @Test
    public void testUnestablishedConnectionsBeforeSessionDoNotAffectServing() throws Exception {
        connectAndDisconnectWithoutEstablishing();
        connectWithInvalidHelloReq();

        final MessageReceiver session = connectAndEstablish();
        waitForIoThread();

        assertEquals(1, calls("onScenarioServingClients"));
        assertEquals(1, calls("start"));
        assertEquals(0, calls("onScenarioServingComplete"));

        session.receiverDisconnected();
        waitForIoThread();

        assertEquals(1, calls("onScenarioServingComplete"));
        assertEquals(1, calls("stop"));
    }
}
