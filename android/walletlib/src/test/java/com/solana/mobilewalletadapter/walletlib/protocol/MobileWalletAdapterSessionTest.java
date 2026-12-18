package com.solana.mobilewalletadapter.walletlib.protocol;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.solana.mobilewalletadapter.common.crypto.ECDSAKeys;
import com.solana.mobilewalletadapter.common.crypto.ECDSASignatures;
import com.solana.mobilewalletadapter.common.protocol.MessageReceiver;
import com.solana.mobilewalletadapter.common.protocol.MessageSender;
import com.solana.mobilewalletadapter.common.protocol.SessionProperties;
import com.solana.mobilewalletadapter.common.util.NotifyingCompletableFuture;
import com.solana.mobilewalletadapter.walletlib.scenario.Scenario;

import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.io.IOException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.List;

@RunWith(RobolectricTestRunner.class)
public class MobileWalletAdapterSessionTest {

    private KeyPair mAssociationKeyPair;
    private TestSession mSession;
    private int mEstablishedCount;
    private int mClosedCount;
    private int mErrorCount;

    private static class TestSession extends MobileWalletAdapterSession {
        TestSession(@NonNull Scenario scenario,
                    @NonNull MessageReceiver decryptedPayloadReceiver,
                    @Nullable StateCallbacks stateCallbacks) {
            super(scenario, decryptedPayloadReceiver, stateCallbacks);
        }

        void clearMessageSender() {
            mMessageSender = null;
        }
    }

    @Before
    public void setUp() throws Exception {
        mAssociationKeyPair = generateKeyPair();
        final byte[] associationPublicKey =
                ECDSAKeys.encodeP256PublicKey((ECPublicKey) mAssociationKeyPair.getPublic());

        final Scenario scenario = new Scenario() {
            @Override
            public byte[] getAssociationPublicKey() { return associationPublicKey; }

            @Override
            public List<SessionProperties.ProtocolVersion> getAssociationProtocolVersions() {
                return List.of(SessionProperties.ProtocolVersion.LEGACY);
            }

            @Override
            public MessageReceiver createMessageReceiver() { throw new UnsupportedOperationException(); }

            @Override
            public NotifyingCompletableFuture<String> startAsync() { throw new UnsupportedOperationException(); }

            @Override
            public void close() {}

            @Override
            public void start() {}
        };

        final MessageReceiver decryptedPayloadReceiver = new MessageReceiver() {
            @Override
            public void receiverConnected(@NonNull MessageSender messageSender) {}

            @Override
            public void receiverDisconnected() {}

            @Override
            public void receiverMessageReceived(@NonNull byte[] payload) {}
        };

        mSession = new TestSession(scenario, decryptedPayloadReceiver,
                new MobileWalletAdapterSession.StateCallbacks() {
                    @Override
                    public void onSessionEstablished() { mEstablishedCount++; }

                    @Override
                    public void onSessionClosed() { mClosedCount++; }

                    @Override
                    public void onSessionError() { mErrorCount++; }
                });
        mSession.receiverConnected(message -> {});
    }

    @NonNull
    private static KeyPair generateKeyPair() throws Exception {
        final KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC");
        kpg.initialize(new ECGenParameterSpec("secp256r1"));
        return kpg.generateKeyPair();
    }

    @NonNull
    private byte[] createHelloReq(@NonNull byte[] encodedPublicKey) throws Exception {
        final Signature ecdsaSignature = Signature.getInstance("SHA256withECDSA");
        ecdsaSignature.initSign(mAssociationKeyPair.getPrivate());
        ecdsaSignature.update(encodedPublicKey);
        final byte[] p1363Sig = ECDSASignatures.convertECP256SignatureDERtoP1363(ecdsaSignature.sign(), 0);
        final byte[] helloReq = Arrays.copyOf(encodedPublicKey, encodedPublicKey.length + p1363Sig.length);
        System.arraycopy(p1363Sig, 0, helloReq, encodedPublicKey.length, p1363Sig.length);
        return helloReq;
    }

    private void establishSession() throws Exception {
        final byte[] publicKey = ECDSAKeys.encodeP256PublicKey((ECPublicKey) generateKeyPair().getPublic());
        mSession.receiverMessageReceived(createHelloReq(publicKey));
        assertEquals(1, mEstablishedCount);
    }

    @Test
    public void testHelloReqWithInvalidPointPrefixTerminatesSession() throws Exception {
        final byte[] publicKey = ECDSAKeys.encodeP256PublicKey((ECPublicKey) generateKeyPair().getPublic());
        publicKey[0] = 0x05;

        mSession.receiverMessageReceived(createHelloReq(publicKey));

        assertEquals(0, mEstablishedCount);
        assertEquals(1, mErrorCount);
    }

    @Test
    public void testHelloReqWithPointNotOnCurveTerminatesSession() throws Exception {
        final byte[] publicKey = new byte[ECDSAKeys.ENCODED_PUBLIC_KEY_LENGTH_BYTES];
        publicKey[0] = 0x04;
        publicKey[32] = 0x01; // x = 1
        publicKey[64] = 0x01; // y = 1

        mSession.receiverMessageReceived(createHelloReq(publicKey));

        assertEquals(0, mEstablishedCount);
        assertEquals(1, mErrorCount);
    }

    @Test
    public void testShortEncryptedMessagesTerminateSession() throws Exception {
        establishSession();

        mSession.receiverMessageReceived(new byte[] { 0, 0, 1 });

        assertEquals(1, mErrorCount);
    }

    @Test
    public void testEncryptedMessageWithoutTagTerminatesSession() throws Exception {
        establishSession();

        mSession.receiverMessageReceived(new byte[] { 0, 0, 0, 1, 0, 0, 0, 0, 0, 0 });

        assertEquals(1, mErrorCount);
    }

    @Test
    public void testSendAfterCloseThrowsIOException() throws Exception {
        establishSession();
        mSession.receiverDisconnected();

        assertThrows(IOException.class, () -> mSession.send(new byte[] { 1 }));
        assertEquals(1, mClosedCount);
    }

    @Test
    public void testSendWithoutMessageSenderThrowsIOException() throws Exception {
        establishSession();
        mSession.clearMessageSender();

        assertThrows(IOException.class, () -> mSession.send(new byte[] { 1 }));
    }
}
