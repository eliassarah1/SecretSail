// Bring in the GoogleLogin
// component from the library
import { GoogleLogin } from '@react-oauth/google';
import jwt from 'jwt-decode'
import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router';
import { useBetween } from 'use-between';
import './signUpWithGoogle.css'
import api, { saveSession } from "../../api";

const SignUpWithGoogle = ({ place }) => {
    const state = useSelector((state) => state.data);
    const { userInfo, setUserInfo, seteditProfileData, } = useBetween(state.useShareState);
    const navigate = useNavigate();



    return (
        <div className="">
            <h4>Please select an account</h4>
            <GoogleLogin
                onSuccess={credentialResponse => {
                    // the backend verifies the Google token and returns our own session.
                    // The city detected on the signup form rides along so a brand-new
                    // Google account is located too.
                    api.loginWithGoogle(credentialResponse.credential, place)
                        .then((session) => {
                            const user = saveSession(session);
                            setUserInfo((lastValue) => {
                                // Same field set as the password login path —
                                // omitting `avatar` here meant a Google sign-in
                                // silently dropped a mark the account already had.
                                return {
                                    ...lastValue,
                                    email: user.email || '',
                                    avatar: user.avatar || '',
                                    notifyEmail: !!user.notifyEmail,
                                    src: user.photo || lastValue.src,
                                    userName: user.userName || lastValue.userName
                                }
                            });
                            seteditProfileData((lastValue) => {
                                return {
                                    ...lastValue,
                                    src: user.photo || lastValue.src
                                }
                            });
                            navigate('/Home', { replace: false });
                        })
                        .catch((err) => {
                            console.log('Login Failed', err.message);
                        });
                }}

                onError={() => {
                    console.log('Login Failed');
                }}

            />
        </div>
    );
}
export default SignUpWithGoogle