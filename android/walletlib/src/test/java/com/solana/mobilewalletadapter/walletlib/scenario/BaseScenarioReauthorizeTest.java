package com.solana.mobilewalletadapter.walletlib.scenario;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;

import android.net.Uri;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.test.core.app.ApplicationProvider;

import com.solana.mobilewalletadapter.common.ProtocolContract;
import com.solana.mobilewalletadapter.common.protocol.SessionProperties;
import com.solana.mobilewalletadapter.walletlib.authorization.AuthIssuerConfig;
import com.solana.mobilewalletadapter.walletlib.authorization.AuthRecord;
import com.solana.mobilewalletadapter.walletlib.authorization.AuthRepository;
import com.solana.mobilewalletadapter.walletlib.authorization.IdentityRecord;
import com.solana.mobilewalletadapter.walletlib.authorization.TestAuthRecords;
import com.solana.mobilewalletadapter.walletlib.protocol.MobileWalletAdapterConfig;
import com.solana.mobilewalletadapter.walletlib.protocol.MobileWalletAdapterServer;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

@RunWith(RobolectricTestRunner.class)
public class BaseScenarioReauthorizeTest {

    private static final String AUTH_TOKEN = "test-auth-token";

    private final AuthRecord mAuthRecord = TestAuthRecords.create("App A",
            Uri.parse("https://a.example.com"), Uri.parse("favicon.ico"), "solana:mainnet");
    private final BlockingQueue<JSONObject> mResponses = new LinkedBlockingQueue<>();
    private final BlockingQueue<ReauthorizeRequest> mReauthorizeRequests = new LinkedBlockingQueue<>();
    private volatile int mRevokeCount;
    private LocalWebSocketServerScenario mScenario;
    private MobileWalletAdapterServer mServer;

    @Before
    public void setUp() throws Exception {
        final MobileWalletAdapterConfig config = new MobileWalletAdapterConfig(
                1, 1, new Object[] { "legacy" }, 0L, new String[] {});
        final LocalScenario.Callbacks callbacks = (LocalScenario.Callbacks) Proxy.newProxyInstance(
                LocalScenario.Callbacks.class.getClassLoader(),
                new Class<?>[] { LocalScenario.Callbacks.class },
                (proxy, method, args) -> {
                    if (method.getName().equals("onReauthorizeRequest")) {
                        mReauthorizeRequests.add((ReauthorizeRequest) args[0]);
                    }
                    return null;
                });
        mScenario = new LocalWebSocketServerScenario(ApplicationProvider.getApplicationContext(),
                config, new AuthIssuerConfig("Test"), callbacks, new byte[0], 1, () -> false,
                List.of(SessionProperties.ProtocolVersion.LEGACY),
                () -> Uri.parse("data:image/png;base64,AAAA"));

        final Field authRepositoryField = BaseScenario.class.getDeclaredField("mAuthRepository");
        authRepositoryField.setAccessible(true);
        authRepositoryField.set(mScenario, new StubAuthRepository());

        mServer = new MobileWalletAdapterServer(config, mScenario.mIoLooper, mScenario.mMethodHandlers);
        mServer.receiverConnected(message -> {
            try {
                mResponses.add(new JSONObject(new String(message, StandardCharsets.UTF_8)));
            } catch (JSONException e) {
                throw new AssertionError(e);
            }
        });
    }

    private void sendAuthorize(@NonNull String identityUri, @NonNull String identityName) {
        final String request = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"authorize\",\"params\":{" +
                "\"identity\":{\"uri\":\"" + identityUri + "\",\"name\":\"" + identityName +
                "\",\"icon\":\"favicon.ico\"},\"auth_token\":\"" + AUTH_TOKEN + "\"}}";
        mServer.receiverMessageReceived(request.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void testReauthorizeWithDifferentIdentityUriFails() throws Exception {
        sendAuthorize("https://b.example.com", "App A");

        assertAuthorizationFailedWithoutSideEffects();
    }

    @Test
    public void testReauthorizeWithMatchingIdentitySucceeds() throws Exception {
        sendAuthorize("https://a.example.com", "App A");

        final ReauthorizeRequest reauthorizeRequest = mReauthorizeRequests.poll(5, TimeUnit.SECONDS);
        assertNotNull(reauthorizeRequest);
        reauthorizeRequest.completeWithReauthorize();

        final JSONObject response = mResponses.poll(5, TimeUnit.SECONDS);
        assertNotNull(response);
        assertEquals(AUTH_TOKEN, response.getJSONObject("result").getString("auth_token"));
        synchronized (mScenario.mLock) {
            assertSame(mAuthRecord, mScenario.mActiveAuthorization);
        }
    }

    private void assertAuthorizationFailedWithoutSideEffects() throws Exception {
        final JSONObject response = mResponses.poll(5, TimeUnit.SECONDS);
        assertNotNull(response);
        assertEquals(ProtocolContract.ERROR_AUTHORIZATION_FAILED,
                response.getJSONObject("error").getInt("code"));
        assertNull(mReauthorizeRequests.poll(100, TimeUnit.MILLISECONDS));
        assertEquals(0, mRevokeCount);
        synchronized (mScenario.mLock) {
            assertNull(mScenario.mActiveAuthorization);
        }
    }

    private class StubAuthRepository implements AuthRepository {
        @Override
        public void start() {}

        @Override
        public void stop() {}

        @Nullable
        @Override
        public AuthRecord fromAuthToken(@NonNull String authToken) {
            return AUTH_TOKEN.equals(authToken) ? mAuthRecord : null;
        }

        @NonNull
        @Override
        public String toAuthToken(@NonNull AuthRecord authRecord) {
            return AUTH_TOKEN;
        }

        @NonNull
        @Override
        public AuthRecord issue(@NonNull String name, @NonNull Uri uri, @NonNull Uri relativeIconUri,
                                @NonNull byte[] publicKey, @Nullable String accountLabel,
                                @NonNull String cluster, @Nullable Uri walletUriBase,
                                @Nullable byte[] scope) {
            throw new UnsupportedOperationException();
        }

        @NonNull
        @Override
        public AuthRecord issue(@NonNull String name, @NonNull Uri uri, @NonNull Uri relativeIconUri,
                                @NonNull AuthorizedAccount account, @NonNull String cluster,
                                @Nullable Uri walletUriBase, @Nullable byte[] scope) {
            throw new UnsupportedOperationException();
        }

        @NonNull
        @Override
        public AuthRecord issue(@NonNull String name, @NonNull Uri uri, @NonNull Uri relativeIconUri,
                                @NonNull AuthorizedAccount[] accounts, @NonNull String cluster,
                                @Nullable Uri walletUriBase, @Nullable byte[] scope) {
            throw new UnsupportedOperationException();
        }

        @Nullable
        @Override
        public AuthRecord reissue(@NonNull AuthRecord authRecord) {
            return authRecord;
        }

        @Override
        public boolean revoke(@NonNull AuthRecord authRecord) {
            mRevokeCount++;
            return true;
        }

        @Override
        public boolean revoke(@NonNull IdentityRecord identityRecord) {
            mRevokeCount++;
            return true;
        }

        @NonNull
        @Override
        public List<IdentityRecord> getAuthorizedIdentities() {
            return List.of();
        }

        @NonNull
        @Override
        public List<AuthRecord> getAuthorizations(@NonNull IdentityRecord identityRecord) {
            return List.of();
        }
    }
}
