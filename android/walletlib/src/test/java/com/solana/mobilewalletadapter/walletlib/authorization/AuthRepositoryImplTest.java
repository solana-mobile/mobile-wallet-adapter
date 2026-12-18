package com.solana.mobilewalletadapter.walletlib.authorization;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;

import androidx.annotation.NonNull;
import androidx.test.core.app.ApplicationProvider;

import com.solana.mobilewalletadapter.walletlib.scenario.AuthorizedAccount;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

import java.io.InputStream;
import java.io.OutputStream;
import java.security.Key;
import java.security.KeyStoreSpi;
import java.security.Provider;
import java.security.SecureRandom;
import java.security.Security;
import java.security.cert.Certificate;
import java.security.spec.AlgorithmParameterSpec;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import javax.crypto.KeyGeneratorSpi;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

@RunWith(RobolectricTestRunner.class)
public class AuthRepositoryImplTest {

    private AuthRepositoryImpl mAuthRepository;

    @Before
    public void setUp() {
        Security.addProvider(new InMemoryKeyStoreProvider());
        mAuthRepository = new AuthRepositoryImpl(ApplicationProvider.getApplicationContext(),
                new AuthIssuerConfig("Test"));
        mAuthRepository.start();
    }

    @After
    public void tearDown() {
        Security.removeProvider(InMemoryKeyStoreProvider.NAME);
    }

    @NonNull
    private AuthRecord issue() {
        return mAuthRepository.issue("App", Uri.parse("https://a.example.com"),
                Uri.parse("favicon.ico"),
                new AuthorizedAccount[] { new AuthorizedAccount(new byte[32], null, null, null, null) },
                "solana:mainnet", null, null);
    }

    @Test
    public void testRepositoryMethodsAfterStopDoNotThrow() {
        final AuthRecord authRecord = issue();
        final String authToken = mAuthRepository.toAuthToken(authRecord);

        mAuthRepository.stop();

        assertNotNull(mAuthRepository.fromAuthToken(authToken));
        assertNotNull(mAuthRepository.reissue(authRecord));
        assertTrue(mAuthRepository.revoke(authRecord));
        assertNotNull(issue());
    }

    // Minimal in-memory stand-in for the AndroidKeyStore provider, which is unavailable in unit tests
    public static class InMemoryKeyStoreProvider extends Provider {
        static final String NAME = "AndroidKeyStore";
        static final Map<String, SecretKey> KEYS = new ConcurrentHashMap<>();

        public InMemoryKeyStoreProvider() {
            super(NAME, 1.0, "in-memory keystore for tests");
            put("KeyStore.AndroidKeyStore", InMemoryKeyStore.class.getName());
            put("KeyGenerator.AES", InMemoryAesKeyGenerator.class.getName());
        }
    }

    public static class InMemoryKeyStore extends KeyStoreSpi {
        @Override
        public Key engineGetKey(String alias, char[] password) {
            return InMemoryKeyStoreProvider.KEYS.get(alias);
        }

        @Override
        public Certificate[] engineGetCertificateChain(String alias) { return null; }

        @Override
        public Certificate engineGetCertificate(String alias) { return null; }

        @Override
        public Date engineGetCreationDate(String alias) { return null; }

        @Override
        public void engineSetKeyEntry(String alias, Key key, char[] password, Certificate[] chain) {}

        @Override
        public void engineSetKeyEntry(String alias, byte[] key, Certificate[] chain) {}

        @Override
        public void engineSetCertificateEntry(String alias, Certificate cert) {}

        @Override
        public void engineDeleteEntry(String alias) {
            InMemoryKeyStoreProvider.KEYS.remove(alias);
        }

        @Override
        public Enumeration<String> engineAliases() {
            return Collections.enumeration(InMemoryKeyStoreProvider.KEYS.keySet());
        }

        @Override
        public boolean engineContainsAlias(String alias) {
            return InMemoryKeyStoreProvider.KEYS.containsKey(alias);
        }

        @Override
        public int engineSize() { return InMemoryKeyStoreProvider.KEYS.size(); }

        @Override
        public boolean engineIsKeyEntry(String alias) { return engineContainsAlias(alias); }

        @Override
        public boolean engineIsCertificateEntry(String alias) { return false; }

        @Override
        public String engineGetCertificateAlias(Certificate cert) { return null; }

        @Override
        public void engineStore(OutputStream stream, char[] password) {}

        @Override
        public void engineLoad(InputStream stream, char[] password) {}
    }

    public static class InMemoryAesKeyGenerator extends KeyGeneratorSpi {
        private String mAlias;

        @Override
        protected void engineInit(SecureRandom random) {}

        @Override
        protected void engineInit(AlgorithmParameterSpec params, SecureRandom random) {
            mAlias = ((KeyGenParameterSpec) params).getKeystoreAlias();
        }

        @Override
        protected void engineInit(int keysize, SecureRandom random) {}

        @Override
        protected SecretKey engineGenerateKey() {
            final byte[] keyBytes = new byte[16];
            new SecureRandom().nextBytes(keyBytes);
            final SecretKey key = new SecretKeySpec(keyBytes, "AES");
            InMemoryKeyStoreProvider.KEYS.put(mAlias, key);
            return key;
        }
    }
}
